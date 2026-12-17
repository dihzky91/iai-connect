import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { adminAuth } from './admin-auth.js';
import { enqueueJob, jobBody, jobStatus, uuid } from './queue.js';
import { validCallback } from './webhooks.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const idParams = {
  type: 'object', required: ['id'], properties: { id: uuid },
};
const textBody = (field: string) => ({
  type: 'object',
  required: [field],
  properties: { [field]: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' } },
});

export function registerApplicationAdmin(app: FastifyInstance, db: Pool, auth: ReturnType<typeof adminAuth>, webhooksEnabled: boolean) {
  app.addHook('onRequest', async (request, reply) => {
    const role = await auth.role(request);
    if (!role) return reply.code(401).send({ error: 'Unauthorized' });
    if (role !== 'admin' || (request.method !== 'GET' && !auth.sameOrigin(request))) {
      return reply.code(403).send({ error: 'Forbidden' });
    }
  });

  app.get('/', async () => {
    const [applications] = await db.query('SELECT id, name FROM gateway_applications ORDER BY name, id');
    const [keys] = await db.query(`
      SELECT id, application_id AS applicationId, label, revoked_at IS NOT NULL AS revoked
      FROM gateway_api_keys ORDER BY label, id
    `);
    return { applications, keys };
  });
  app.post<{ Body: { name: string } }>('/', { schema: { body: textBody('name') } }, async (request, reply) => {
    const id = randomUUID();
    const name = request.body.name.trim();
    await db.execute('INSERT INTO gateway_applications (id, name) VALUES (?, ?)', [id, name]);
    return reply.code(201).send({ id, name });
  });
  app.post<{ Params: { id: string }; Body: { label: string } }>(
    '/:id/keys', { schema: { params: idParams, body: textBody('label') } }, async (request, reply) => {
      const id = randomUUID();
      const key = `iai_${randomBytes(32).toString('hex')}`;
      const [result] = await db.execute<ResultSetHeader>(
        `INSERT INTO gateway_api_keys (id, application_id, label, token_hash)
         SELECT ?, id, ?, ? FROM gateway_applications WHERE id = ?`,
        [id, request.body.label.trim(), hash(key), request.params.id.toLowerCase()],
      );
      if (!result.affectedRows) return reply.code(404).send({ error: 'Application not found' });
      return reply.code(201).send({ id, key });
    },
  );
  app.delete<{ Params: { id: string } }>('/keys/:id', { schema: { params: idParams } }, async (request, reply) => {
    await db.execute(
      'UPDATE gateway_api_keys SET revoked_at = UTC_TIMESTAMP(3) WHERE id = ? AND revoked_at IS NULL',
      [request.params.id.toLowerCase()],
    );
    return reply.code(204).send();
  });
  if (!webhooksEnabled) return;
  app.get<{ Params: { id: string } }>('/:id/webhook', { schema: { params: idParams } }, async (request) => {
    const id = request.params.id.toLowerCase();
    const [[config]] = await db.execute<RowDataPacket[]>(
      'SELECT callback_url AS url FROM gateway_webhooks WHERE application_id = ?', [id],
    );
    const [history] = await db.execute(
      `SELECT events.id, events.job_status AS jobStatus, events.delivery_status AS status, events.attempts,
        (SELECT http_status FROM gateway_webhook_attempts
         WHERE event_id = events.id ORDER BY attempt_no DESC LIMIT 1) AS httpStatus
       FROM gateway_webhook_events events WHERE events.application_id = ?
       ORDER BY events.occurred_at DESC, events.id DESC LIMIT 10`,
      [id],
    );
    return { url: config?.url ?? '', history };
  });
  app.put<{ Params: { id: string }; Body: { url: string; secret: string } }>('/:id/webhook', {
    schema: {
      params: idParams,
      body: {
        type: 'object', required: ['url', 'secret'],
        properties: { url: { type: 'string', maxLength: 300 }, secret: { type: 'string', maxLength: 128 } },
      },
    },
  }, async (request, reply) => {
    const { url, secret } = request.body;
    const id = request.params.id.toLowerCase();
    if (!url) {
      await db.execute('DELETE FROM gateway_webhooks WHERE application_id = ?', [id]);
      return reply.code(204).send();
    }
    if (!validCallback(url) || secret.length < 32) return reply.code(400).send({ error: 'Invalid webhook configuration' });
    const [result] = await db.execute<ResultSetHeader>(
      `INSERT INTO gateway_webhooks (application_id, revision, callback_url, signing_secret)
       SELECT id, ?, ?, ? FROM gateway_applications WHERE id = ?
       ON DUPLICATE KEY UPDATE revision = VALUES(revision), callback_url = VALUES(callback_url),
         signing_secret = VALUES(signing_secret)`,
      [randomUUID(), url, Buffer.from(secret), id],
    );
    return reply.code(result.affectedRows ? 204 : 404).send();
  });
}

export function registerApplicationApi(app: FastifyInstance, db: Pool, allowSimulatedFailure: boolean) {
  app.decorateRequest('applicationId', null);
  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const key = /^Bearer (iai_[a-f0-9]{64})$/.exec(request.headers.authorization ?? '')?.[1];
    if (!key) return reply.code(401).send({ error: 'Unauthorized' });
    const [[application]] = await db.execute<RowDataPacket[]>(
      'SELECT application_id FROM gateway_api_keys WHERE token_hash = ? AND revoked_at IS NULL',
      [hash(key)],
    );
    if (!application) return reply.code(401).send({ error: 'Unauthorized' });
    request.setDecorator('applicationId', application.application_id);
  });
  app.put<{ Params: { id: string }; Body: { delaySeconds: number; failOnce?: boolean } }>(
    '/jobs/:id', {
      schema: { params: idParams, body: { ...jobBody, properties: { ...jobBody.properties, failOnce: { type: 'boolean' } } } },
    }, async (request, reply) => {
      const applicationId = request.getDecorator<string>('applicationId');
      const id = request.params.id.toLowerCase();
      const connection = await db.getConnection();
      let jobId = randomUUID();
      try {
        await connection.beginTransaction();
        await enqueueJob(connection, jobId, request.body.delaySeconds, allowSimulatedFailure && request.body.failOnce);
        await connection.execute(
          'INSERT INTO gateway_application_jobs (application_id, request_id, job_id) VALUES (?, ?, ?)',
          [applicationId, id, jobId],
        );
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        if ((error as { code?: string }).code !== 'ER_DUP_ENTRY') throw error;
        const [[existing]] = await connection.execute<RowDataPacket[]>(
          'SELECT job_id FROM gateway_application_jobs WHERE application_id = ? AND request_id = ?',
          [applicationId, id],
        );
        if (!existing) throw error;
        jobId = existing.job_id;
      } finally {
        connection.release();
      }
      return reply.code(202).send({ id, jobId });
    },
  );
  app.get<{ Params: { id: string } }>('/jobs/:id', { schema: { params: idParams } }, async (request, reply) => {
    const [[job]] = await db.execute<RowDataPacket[]>(
      `SELECT links.request_id AS id, ${jobStatus} AS status
       FROM gateway_application_jobs links JOIN poc_jobs jobs ON jobs.id = links.job_id
       WHERE links.application_id = ? AND links.request_id = ?`,
      [request.getDecorator<string>('applicationId'), request.params.id.toLowerCase()],
    );
    return job ?? reply.code(404).send({ error: 'Job not found' });
  });
}
