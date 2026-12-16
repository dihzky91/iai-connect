import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import Fastify from 'fastify';
import { createPool } from 'mysql2/promise';
import type { ResultSetHeader } from 'mysql2';

const { POC_TOKEN, DB_HOST, DB_USER, DB_PASSWORD, DB_NAME, PORT } = process.env;
if (!POC_TOKEN || POC_TOKEN.length < 32 || !DB_USER || !DB_PASSWORD || !DB_NAME) {
  throw new Error('Set POC_TOKEN (32+ characters), DB_USER, DB_PASSWORD and DB_NAME');
}

const db = createPool({
  host: DB_HOST ?? '127.0.0.1',
  user: DB_USER,
  password: DB_PASSWORD,
  database: DB_NAME,
  connectionLimit: 5,
  queueLimit: 10,
});
const app = Fastify({ logger: true, bodyLimit: 4096 });
const bootId = randomUUID();
const digest = (value: string) => createHash('sha256').update(value).digest();
const expectedToken = digest(`Bearer ${POC_TOKEN}`);

app.get('/health', async () => ({ ok: true }));
app.register(async (diagnostics) => {
  diagnostics.addHook('onRequest', async (request, reply) => {
    if (!timingSafeEqual(digest(request.headers.authorization ?? ''), expectedToken)) {
      return reply.code(401).send({ error: 'Unauthorized' });
    }
  });

  diagnostics.get('/metrics', async () => {
    await db.query('SELECT 1 FROM poc_jobs LIMIT 0');
    return { bootId, uptimeSeconds: process.uptime(), rssBytes: process.memoryUsage.rss() };
  });

  diagnostics.put<{ Params: { id: string }; Body: { delaySeconds: number } }>(
    '/jobs/:id',
    {
      schema: {
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' } },
        },
        body: {
          type: 'object',
          required: ['delaySeconds'],
          properties: { delaySeconds: { type: 'integer', minimum: 0, maximum: 86400 } },
        },
      },
    },
    async (request, reply) => {
      const id = request.params.id.toLowerCase();
      await db.execute(
        `INSERT INTO poc_jobs (id, available_at)
         VALUES (?, TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP(3)))
         ON DUPLICATE KEY UPDATE id = id`,
        [id, request.body.delaySeconds],
      );
      return reply.code(202).send({ id });
    },
  );

  diagnostics.post('/drain', async () => {
    // The simulated delivery has no external side effect.
    const [result] = await db.execute<ResultSetHeader>(
      `UPDATE poc_jobs SET completed_at = UTC_TIMESTAMP(3)
       WHERE completed_at IS NULL AND available_at <= UTC_TIMESTAMP(3)
       ORDER BY available_at, id LIMIT 10`,
    );
    return { completed: result.affectedRows };
  });
}, { prefix: '/poc' });

const sample = setInterval(() => {
  app.log.info({ bootId, uptimeSeconds: process.uptime(), rssBytes: process.memoryUsage.rss() }, 'runtime sample');
}, 60_000);
sample.unref();

app.addHook('onClose', async () => {
  clearInterval(sample);
  await db.end();
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().catch((error) => {
      app.log.error(error);
      process.exitCode = 1;
    });
  });
}
// Hostinger loads this entry point with require(), which disallows top-level await.
app.listen({ host: '0.0.0.0', port: Number(PORT ?? 3000) }, (error) => {
  if (error) {
    app.log.error(error, 'PoC startup failed');
    process.exitCode = 1;
    return;
  }
  app.log.info({ bootId, nodeVersion: process.version }, 'PoC boot');
});
