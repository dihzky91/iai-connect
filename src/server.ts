import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import type { FastifyReply } from 'fastify';
import { createPool } from 'mysql2/promise';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { adminAuth } from './admin-auth.js';
import { registerApplicationAdmin, registerApplicationApi } from './applications.js';
import { enqueueJob, jobBody, uuid } from './queue.js';

const { POC_TOKEN, DB_HOST, DB_PORT, DB_TLS, DB_USER, DB_PASSWORD, DB_NAME, PORT } = process.env;
if (!POC_TOKEN || POC_TOKEN.length < 32 || !DB_USER || !DB_PASSWORD || !DB_NAME) {
  throw new Error('Set POC_TOKEN (32+ characters), DB_USER, DB_PASSWORD and DB_NAME');
}

const dbPort = Number(DB_PORT ?? 3306);
if (!Number.isInteger(dbPort) || dbPort < 1 || dbPort > 65535) {
  throw new Error('DB_PORT must be an integer between 1 and 65535');
}
if (DB_TLS !== undefined && DB_TLS !== 'true' && DB_TLS !== 'false') {
  throw new Error('DB_TLS must be true or false');
}

const db = createPool({
  host: DB_HOST ?? '127.0.0.1',
  port: dbPort,
  ssl: DB_TLS === 'true' ? { minVersion: 'TLSv1.2', rejectUnauthorized: true, verifyIdentity: true } : undefined,
  user: DB_USER,
  password: DB_PASSWORD,
  database: DB_NAME,
  connectTimeout: 8000,
  connectionLimit: 5,
  maxIdle: 2,
  idleTimeout: 30_000,
  queueLimit: 10,
});
const app = Fastify({ logger: true, bodyLimit: 4096 });
const bootId = randomUUID();
const digest = (value: string) => createHash('sha256').update(value).digest();
const expectedToken = digest(`Bearer ${POC_TOKEN}`);
const localDashboard = process.argv.includes('--local-dashboard');
const dashboardPort = 3101;
const auth = adminAuth(db, localDashboard);

app.register(async (admin) => {
  admin.addHook('onRequest', async (_request, reply) => {
    reply.header('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'no-store');
  });
  const renderLogin = (reply: FastifyReply, message = '') => reply.type('text/html').send(
    readFileSync(new URL('../dashboard/login.html', import.meta.url), 'utf8').replace('<!-- login-error -->', message),
  );
  auth.register(admin, renderLogin);
  admin.register(async (applications) => registerApplicationAdmin(applications, db, auth), { prefix: '/api/applications' });
  const assets = [
    ['', 'index.html', 'text/html; charset=utf-8'],
    ['/perangkat', 'perangkat.html', 'text/html; charset=utf-8'],
    ['/perangkat.js', 'perangkat.js', 'text/javascript; charset=utf-8'],
    ['/dashboard.css', 'dashboard.css', 'text/css; charset=utf-8'],
    ['/dashboard.js', 'dashboard.js', 'text/javascript; charset=utf-8'],
    ['/aplikasi', 'aplikasi.html', 'text/html; charset=utf-8'],
    ['/aplikasi.js', 'aplikasi.js', 'text/javascript; charset=utf-8'],
  ];
  for (const [path, file, contentType] of assets) {
    const content = readFileSync(new URL(`../dashboard/${file}`, import.meta.url));
    admin.get(path, async (request, reply) => {
      if (contentType.startsWith('text/html')) {
        const role = await auth.role(request);
        if (!role) return reply.redirect('/admin/login');
        if (path === '/aplikasi' && role !== 'admin') return reply.redirect('/admin');
        const link = role === 'admin' ? '<a href="/admin/aplikasi">Aplikasi</a>' : '';
        return reply.type(contentType).send(content.toString('utf8').replace('<!-- applications-nav -->', link));
      }
      return reply.type(contentType).send(content);
    });
  }
}, { prefix: '/admin' });

app.register(async (api) => registerApplicationApi(api, db), { prefix: '/api/v1' });

app.get('/health', async () => ({ ok: true }));
if (localDashboard) app.get('/', async (_request, reply) => reply.redirect('/admin'));
app.register(async (diagnostics) => {
  diagnostics.addHook('onRequest', async (request, reply) => {
    if (timingSafeEqual(digest(request.headers.authorization ?? ''), expectedToken)) return;
    const role = await auth.role(request);
    if (!role) return reply.code(401).send({ error: 'Unauthorized' });
    if (request.method === 'GET' || request.method === 'HEAD') return;
    if (role !== 'admin' || !auth.sameOrigin(request)) return reply.code(403).send({ error: 'Forbidden' });
  });

  diagnostics.get('/metrics', async () => {
    await db.query('SELECT 1 FROM poc_jobs LIMIT 0');
    return { bootId, uptimeSeconds: process.uptime(), rssBytes: process.memoryUsage.rss() };
  });

  diagnostics.get('/jobs', async (_request, reply) => {
    const [jobs] = await db.query<RowDataPacket[]>(`
        SELECT id,
          DATE_FORMAT(available_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS availableAt,
          DATE_FORMAT(completed_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS completedAt,
          SUM(completed_at IS NULL) OVER () AS pendingCount,
          COUNT(completed_at) OVER () AS completedCount
        FROM poc_jobs
        ORDER BY completed_at IS NOT NULL,
          CASE WHEN completed_at IS NULL THEN available_at END ASC,
          completed_at DESC, id
        LIMIT 50
    `);
    return reply.header('Cache-Control', 'no-store').send({
      pending: Number(jobs[0]?.pendingCount ?? 0),
      completed: Number(jobs[0]?.completedCount ?? 0),
      jobs: jobs.map(({ id, availableAt, completedAt }) => ({ id, availableAt, completedAt })),
    });
  });

  diagnostics.put<{ Params: { id: string }; Body: { delaySeconds: number } }>(
    '/jobs/:id',
    {
      schema: {
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: uuid },
        },
        body: jobBody,
      },
    },
    async (request, reply) => {
      const id = request.params.id.toLowerCase();
      await enqueueJob(db, id, request.body.delaySeconds);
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
app.listen({
  host: localDashboard ? '127.0.0.1' : '0.0.0.0',
  port: localDashboard ? dashboardPort : Number(PORT ?? 3000),
}, (error) => {
  if (error) {
    app.log.error(error, 'PoC startup failed');
    process.exitCode = 1;
    return;
  }
  app.log.info({ bootId, nodeVersion: process.version }, 'PoC boot');
});
