import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool, RowDataPacket } from 'mysql2/promise';

type Role = 'admin' | 'viewer';
const derive = promisify(scrypt);
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const dummyHash = '0'.repeat(64) + ':' + '0'.repeat(64);

export function adminAuth(db: Pool, local: boolean) {
  const name = local ? 'iai_admin_local' : '__Host-iai_admin';
  const cookie = `Path=/; HttpOnly; SameSite=Strict${local ? '' : '; Secure'}`;
  const token = (request: FastifyRequest) =>
    request.headers.cookie?.match(new RegExp(`(?:^|; *)${name}=([a-f0-9]{64})(?:;|$)`))?.[1];
  const sameOrigin = (request: FastifyRequest) =>
    request.headers.origin === `${local ? 'http' : 'https'}://${request.headers.host}`;
  const loginAttempts = new Map<string, { count: number; until: number }>();

  async function role(request: FastifyRequest): Promise<Role | undefined> {
    const value = token(request);
    if (!value) return;
    const [[user]] = await db.execute<RowDataPacket[]>(
      `SELECT u.role FROM admin_sessions s JOIN admin_users u USING (username)
       WHERE s.token_hash = ? AND s.expires_at > UTC_TIMESTAMP() AND u.enabled = TRUE`,
      [hash(value)],
    );
    return user?.role;
  }

  function register(app: FastifyInstance, renderLogin: (reply: FastifyReply, message?: string) => unknown) {
    app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' },
      (_request, body, done) => done(null, new URLSearchParams(body as string)));

    app.get('/login', async (request, reply) =>
      await role(request) ? reply.redirect('/admin') : renderLogin(reply));

    app.get('/session', async (request, reply) => {
      const currentRole = await role(request);
      return currentRole ? { role: currentRole } : reply.code(401).send({ error: 'Unauthorized' });
    });

    app.post<{ Body: URLSearchParams }>('/login', async (request, reply) => {
      if (!sameOrigin(request) || !(request.body instanceof URLSearchParams)) {
        return reply.code(403).send({ error: 'Forbidden' });
      }
      const now = Date.now();
      for (const [ip, attempt] of loginAttempts) {
        if (attempt.until <= now) loginAttempts.delete(ip);
      }
      const attempt = loginAttempts.get(request.ip) ?? { count: 0, until: now + 60_000 };
      if (attempt.count >= 5 || (!loginAttempts.has(request.ip) && loginAttempts.size >= 1024)) {
        return renderLogin(reply.code(429), 'Terlalu banyak percobaan. Coba lagi dalam satu menit.');
      }
      attempt.count += 1;
      loginAttempts.set(request.ip, attempt);

      const username = request.body.get('username')?.trim() ?? '';
      const password = request.body.get('password') ?? '';
      if (!username || username.length > 100 || !password || password.length > 256) {
        return renderLogin(reply.code(400), 'Periksa username dan kata sandi.');
      }
      const [[user]] = await db.execute<RowDataPacket[]>(
        'SELECT username, password_hash FROM admin_users WHERE username = ? AND enabled = TRUE',
        [username],
      );
      const [salt, expected] = (user?.password_hash ?? dummyHash).split(':');
      const actual = await derive(password, Buffer.from(salt, 'hex'), 32) as Buffer;
      if (!timingSafeEqual(actual, Buffer.from(expected, 'hex')) || !user) {
        return renderLogin(reply.code(401), 'Username atau kata sandi salah.');
      }

      const session = randomBytes(32).toString('hex');
      const previous = token(request);
      await db.execute('DELETE FROM admin_sessions WHERE expires_at <= UTC_TIMESTAMP() OR token_hash = ?', [previous ? hash(previous) : '']);
      await db.execute(
        'INSERT INTO admin_sessions VALUES (?, ?, UTC_TIMESTAMP() + INTERVAL 8 HOUR)',
        [hash(session), user.username],
      );
      loginAttempts.delete(request.ip);
      return reply.header('Set-Cookie', `${name}=${session}; ${cookie}; Max-Age=28800`).code(303).redirect('/admin');
    });

    app.post('/logout', async (request, reply) => {
      if (!sameOrigin(request)) return reply.code(403).send({ error: 'Forbidden' });
      const value = token(request);
      if (value) await db.execute('DELETE FROM admin_sessions WHERE token_hash = ?', [hash(value)]);
      return reply.header('Set-Cookie', `${name}=; ${cookie}; Max-Age=0`).code(303).redirect('/admin/login');
    });
  }

  return { register, role, sameOrigin };
}
