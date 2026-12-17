import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import type { FastifyReply } from 'fastify';
import { createPool } from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2';
import { adminAuth } from './admin-auth.js';
import { registerApplicationAdmin, registerApplicationApi } from './applications.js';
import { drainQueue, enqueueJob, jobBody, jobStatus, retryJob, uuid } from './queue.js';
import { registerTemplates } from './templates.js';
import { drainWebhooks } from './webhooks.js';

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
const autoDrain = localDashboard && process.argv.includes('--auto-drain');
const autoDrainInterval = 5000;
const dashboardPort = 3101;
const auth = adminAuth(db, localDashboard);
let activeDrain: Promise<Awaited<ReturnType<typeof drainQueue>>> | undefined;
let autoDrainTimer: NodeJS.Timeout | undefined;
let stopping = false;

async function processQueue() {
  const result = await drainQueue(db, localDashboard);
  if (localDashboard) await drainWebhooks(db);
  return result;
}

function drainOnce() {
  activeDrain ??= processQueue().finally(() => { activeDrain = undefined; });
  return activeDrain;
}

function scheduleDrain() {
  if (stopping) return;
  autoDrainTimer = setTimeout(() => {
    void drainOnce()
      .catch(error => app.log.error({ err: error }, 'Automatic queue processing failed'))
      .finally(scheduleDrain);
  }, autoDrainInterval);
  autoDrainTimer.unref();
}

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
  admin.register(async (applications) => registerApplicationAdmin(applications, db, auth, localDashboard), { prefix: '/api/applications' });
  admin.register(async (templates) => registerTemplates(templates, db, auth), { prefix: '/api/templates' });
  const assets = [
    ['', 'index.html', 'text/html; charset=utf-8'],
    ['/perangkat', 'perangkat.html', 'text/html; charset=utf-8'],
    ['/perangkat.js', 'perangkat.js', 'text/javascript; charset=utf-8'],
    ['/dashboard.css', 'dashboard.css', 'text/css; charset=utf-8'],
    ['/dashboard.js', 'dashboard.js', 'text/javascript; charset=utf-8'],
    ['/aplikasi', 'aplikasi.html', 'text/html; charset=utf-8'],
    ['/aplikasi.js', 'aplikasi.js', 'text/javascript; charset=utf-8'],
    ['/template', 'template.html', 'text/html; charset=utf-8'],
    ['/template.js', 'template.js', 'text/javascript; charset=utf-8'],
  ];
  for (const [path, file, contentType] of assets) {
    const content = readFileSync(new URL(`../dashboard/${file}`, import.meta.url));
    admin.get(path, async (request, reply) => {
      if (contentType.startsWith('text/html')) {
        const role = await auth.role(request);
        if (!role) return reply.redirect('/admin/login');
        if ((path === '/aplikasi' || path === '/template') && role !== 'admin') return reply.redirect('/admin');
        const link = role === 'admin' ? '<a href="/admin/aplikasi">Aplikasi</a><a href="/admin/template">Template</a>' : '';
        return reply.type(contentType).send(content.toString('utf8').replace('<!-- applications-nav -->', link)
          .replace('data-webhooks="local"', localDashboard ? 'data-webhooks="enabled"' : '')
          .replace('data-auto-drain="local"', autoDrain ? 'data-auto-drain="enabled"' : ''));
      }
      return reply.type(contentType).send(content);
    });
  }
}, { prefix: '/admin' });

app.register(async (api) => registerApplicationApi(api, db, localDashboard), { prefix: '/api/v1' });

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

  if (localDashboard) {
    diagnostics.get<{ Params: { id: string } }>('/jobs/:id/webhooks', {
      schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } },
    }, async (request, reply) => {
      const [history] = await db.execute<RowDataPacket[]>(`
        SELECT events.id, events.job_status AS jobStatus, events.delivery_status AS status,
          attempts.attempt_no AS attempt, attempts.http_status AS httpStatus,
          DATE_FORMAT(attempts.attempted_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS attemptedAt
        FROM gateway_application_jobs links
        JOIN gateway_webhook_events events
          ON events.application_id = links.application_id AND events.job_id = links.job_id
        LEFT JOIN gateway_webhook_attempts attempts ON attempts.event_id = events.id
        WHERE links.job_id = ?
        ORDER BY events.occurred_at DESC, events.id DESC, attempts.attempt_no
      `, [request.params.id.toLowerCase()]);
      return reply.header('Cache-Control', 'no-store').send(history);
    });
  }

  diagnostics.get<{ Querystring: { job?: string } }>('/jobs', {
    schema: { querystring: { type: 'object', properties: { job: uuid } } },
  }, async (request, reply) => {
    const [jobs] = await db.execute<RowDataPacket[]>(`
        SELECT jobs.id, applications.name AS applicationName, messages.template_name AS templateName, ${jobStatus} AS status,
          DATE_FORMAT(jobs.available_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS availableAt,
          DATE_FORMAT(jobs.completed_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS completedAt,
          jobs.attempt_count AS attempts,
          (SELECT failure_reason FROM poc_job_attempts
           WHERE job_id = jobs.id AND failure_reason IS NOT NULL
           ORDER BY attempt_no DESC LIMIT 1) AS lastFailure,
          SUM(jobs.completed_at IS NULL AND jobs.failed_at IS NULL) OVER () AS pendingCount,
          COUNT(jobs.completed_at) OVER () AS completedCount,
          COUNT(jobs.failed_at) OVER () AS failedCount
        FROM poc_jobs jobs
        LEFT JOIN gateway_application_jobs links ON links.job_id = jobs.id
        LEFT JOIN gateway_applications applications ON applications.id = links.application_id
        LEFT JOIN scheduled_messages messages ON messages.job_id = jobs.id
        ORDER BY (jobs.id = ?) DESC, jobs.completed_at IS NOT NULL,
          CASE WHEN jobs.completed_at IS NULL THEN jobs.available_at END ASC,
          jobs.completed_at DESC, jobs.id
        LIMIT 50
    `, [request.query.job?.toLowerCase() ?? null]);
    return reply.header('Cache-Control', 'no-store').send({
      pending: Number(jobs[0]?.pendingCount ?? 0),
      completed: Number(jobs[0]?.completedCount ?? 0),
      failed: Number(jobs[0]?.failedCount ?? 0),
      jobs: jobs.map(({ id, applicationName, templateName, status, availableAt, completedAt, attempts, lastFailure }) =>
        ({ id, applicationName, templateName, status, availableAt, completedAt, attempts, lastFailure })),
    });
  });

  diagnostics.put<{ Params: { id: string }; Body: { delaySeconds: number; failOnce?: boolean } }>(
    '/jobs/:id',
    {
      schema: {
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: uuid },
        },
        body: { ...jobBody, properties: { ...jobBody.properties, failOnce: { type: 'boolean' } } },
      },
    },
    async (request, reply) => {
      const id = request.params.id.toLowerCase();
      await enqueueJob(db, id, request.body.delaySeconds, request.body.failOnce);
      return reply.code(202).send({ id });
    },
  );

  diagnostics.post('/drain', async () => localDashboard ? drainOnce() : processQueue());

  diagnostics.post<{ Params: { id: string } }>('/jobs/:id/retry', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } },
  }, async (request, reply) => {
    const role = await auth.role(request);
    if (!role) return reply.code(401).send({ error: 'Unauthorized' });
    if (role !== 'admin' || !auth.sameOrigin(request)) return reply.code(403).send({ error: 'Forbidden' });
    if (!await retryJob(db, request.params.id.toLowerCase())) {
      return reply.code(409).send({ error: 'Only failed jobs can be retried' });
    }
    return reply.code(202).send({ status: 'pending' });
  });
}, { prefix: '/poc' });

const sample = setInterval(() => {
  app.log.info({ bootId, uptimeSeconds: process.uptime(), rssBytes: process.memoryUsage.rss() }, 'runtime sample');
}, 60_000);
sample.unref();

app.addHook('preClose', async () => {
  stopping = true;
  clearTimeout(autoDrainTimer);
});
app.addHook('onClose', async () => {
  clearInterval(sample);
  await activeDrain?.catch(() => undefined);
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
  if (autoDrain) scheduleDrain();
  app.log.info({ bootId, nodeVersion: process.version }, 'PoC boot');
});
