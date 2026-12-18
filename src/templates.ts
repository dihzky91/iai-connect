import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { adminAuth } from './admin-auth.js';
import { uuid } from './queue.js';

const placeholders = /\{\{\s*([A-Za-z][A-Za-z0-9_]{0,31})\s*\}\}/g;
const names = (body: string) => [...new Set([...body.matchAll(placeholders)].map(match => match[1]))];
const params = { type: 'object', required: ['id'], properties: { id: uuid } };
const templateBody = {
  type: 'object', required: ['name', 'body'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' },
    body: { type: 'string', minLength: 1, maxLength: 1500, pattern: '\\S' },
  },
};
const values = {
  type: 'object', maxProperties: 12,
  patternProperties: { '^[A-Za-z][A-Za-z0-9_]{0,31}$': { type: 'string', maxLength: 250 } },
  additionalProperties: false,
};
type Template = { name: string; body: string };
type Values = { values: Record<string, string> };
type Schedule = Values & { templateId: string; applicationId?: string; scheduledAt?: string };

export function registerTemplates(app: FastifyInstance, db: Pool, auth: ReturnType<typeof adminAuth>) {
  app.addHook('onRequest', async (request, reply) => {
    const role = await auth.role(request);
    if (!role) return reply.code(401).send({ error: 'Unauthorized' });
    if (role !== 'admin' || (request.method !== 'GET' && !auth.sameOrigin(request))) {
      return reply.code(403).send({ error: 'Forbidden' });
    }
  });

  async function resolveTemplate(id: string, input: Record<string, string>) {
    const [[template]] = await db.execute<RowDataPacket[]>('SELECT name, body FROM message_templates WHERE id = ?', [id.toLowerCase()]);
    if (!template) return { status: 404 as const, error: 'Template tidak ditemukan.' };
    const missing = names(template.body).filter(name => !Object.hasOwn(input, name) || !input[name].trim());
    if (missing.length) return { status: 400 as const, error: `Isi variabel ${missing.join(', ')}.` };
    const body = (template.body as string).replace(placeholders, (_match, name: string) => input[name]);
    if ([...body].length > 4096) return { status: 400 as const, error: 'Hasil pesan melebihi 4096 karakter.' };
    return { status: 200 as const, name: template.name as string, body };
  }

  app.get<{ Params: { id: string } }>('/jobs/:id', { schema: { params } }, async (request) => {
    const [[message]] = await db.execute<RowDataPacket[]>(
      'SELECT body FROM scheduled_messages WHERE job_id = ?', [request.params.id.toLowerCase()],
    );
    return { body: message?.body ?? null };
  });
  app.get('/', async () => {
    const [templates] = await db.query<RowDataPacket[]>('SELECT id, name, body FROM message_templates ORDER BY name, id');
    return templates.map(({ id, name, body }) => ({ id, name, body, variables: names(body) }));
  });
  app.post<{ Body: Template }>('/', { schema: { body: templateBody }, bodyLimit: 8192 }, async (request, reply) => {
    const { name, body } = request.body;
    if (names(body).length > 12) return reply.code(400).send({ error: 'Satu template dapat memuat hingga 12 variabel.' });
    const id = randomUUID();
    await db.execute('INSERT INTO message_templates (id, name, body) VALUES (?, ?, ?)', [id, name.trim(), body.trim()]);
    return reply.code(201).send({ id });
  });
  app.put<{ Params: { id: string }; Body: Template }>('/:id', {
    schema: { params, body: templateBody }, bodyLimit: 8192,
  }, async (request, reply) => {
    const { name, body } = request.body;
    if (names(body).length > 12) return reply.code(400).send({ error: 'Satu template dapat memuat hingga 12 variabel.' });
    const id = request.params.id.toLowerCase();
    const [result] = await db.execute<ResultSetHeader>(
      'UPDATE message_templates SET name = ?, body = ? WHERE id = ?', [name.trim(), body.trim(), id],
    );
    return result.affectedRows ? { id } : reply.code(404).send({ error: 'Template tidak ditemukan.' });
  });
  app.post<{ Params: { id: string }; Body: Values }>('/:id/preview', {
    schema: { params, body: { type: 'object', required: ['values'], properties: { values } } }, bodyLimit: 16384,
  }, async (request, reply) => {
    const result = await resolveTemplate(request.params.id, request.body.values);
    return result.status === 200 ? { body: result.body } : reply.code(result.status).send({ error: result.error });
  });
  app.put<{ Params: { id: string }; Body: Schedule }>('/schedule/:id', {
    schema: { params, body: {
      type: 'object', required: ['templateId', 'values'],
      properties: { templateId: uuid, applicationId: uuid, values, scheduledAt: {
        type: 'string', pattern: '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$',
      } },
    } },
    bodyLimit: 16384,
  }, async (request, reply) => {
    const id = request.params.id.toLowerCase();
    const [[existing]] = await db.execute<RowDataPacket[]>('SELECT job_id FROM scheduled_messages WHERE job_id = ?', [id]);
    if (existing) return reply.code(202).send({ id });
    const { templateId, applicationId, scheduledAt } = request.body;
    let time: string | null = null;
    if (scheduledAt) {
      const date = new Date(scheduledAt);
      if (Number.isNaN(date.valueOf()) || date.toISOString() !== scheduledAt || date.valueOf() <= Date.now()) {
        return reply.code(400).send({ error: 'Pilih waktu jadwal yang masih akan datang.' });
      }
      time = scheduledAt.slice(0, 23).replace('T', ' ');
    }
    const rendered = await resolveTemplate(templateId, request.body.values);
    if (rendered.status !== 200) return reply.code(rendered.status).send({ error: rendered.error });

    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const appId = applicationId?.toLowerCase();
      if (appId) {
        const [[application]] = await connection.execute<RowDataPacket[]>(
          'SELECT id FROM gateway_applications WHERE id = ?', [appId],
        );
        if (!application) {
          await connection.rollback();
          return reply.code(404).send({ error: 'Aplikasi tidak ditemukan.' });
        }
      }
      await connection.execute(
        'INSERT INTO poc_jobs (id, available_at) VALUES (?, COALESCE(CAST(? AS DATETIME(3)), UTC_TIMESTAMP(3)))',
        [id, time],
      );
      await connection.execute(
        'INSERT INTO scheduled_messages (job_id, template_name, body) VALUES (?, ?, ?)',
        [id, rendered.name, rendered.body],
      );
      if (appId) {
        await connection.execute(
          'INSERT INTO gateway_application_jobs (application_id, request_id, job_id) VALUES (?, ?, ?)',
          [appId, id, id],
        );
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      if ((error as { code?: string }).code !== 'ER_DUP_ENTRY') throw error;
      const [[duplicate]] = await connection.execute<RowDataPacket[]>(
        'SELECT job_id FROM scheduled_messages WHERE job_id = ?', [id],
      );
      if (!duplicate) return reply.code(409).send({ error: 'ID tugas sudah digunakan.' });
    } finally {
      connection.release();
    }
    return reply.code(202).send({ id });
  });
}
