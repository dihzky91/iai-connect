const { createHmac, timingSafeEqual } = require('node:crypto');
const { createServer } = require('node:http');

const secret = process.env.WEBHOOK_SECRET;
if (!secret || secret.length < 32) throw new Error('Set WEBHOOK_SECRET (32+ characters)');
const seen = new Set();
const failFirst = process.argv.includes('--fail-first');

createServer(async (request, response) => {
  if (request.method !== 'POST' || !/^\/webhooks\/[a-zA-Z0-9_-]+$/.test(request.url)) {
    response.writeHead(404).end();
    return;
  }
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > 4096) {
        response.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(body).digest('hex')}`);
    const signature = Buffer.from(request.headers['x-iai-signature'] ?? '');
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) {
      response.writeHead(401).end();
      return;
    }
    const { id, status } = JSON.parse(body);
    if (typeof id !== 'string' || !['completed', 'failed'].includes(status)) {
      response.writeHead(400).end();
      return;
    }
    const first = !seen.has(id);
    seen.add(id);
    const code = failFirst && first ? 500 : 204;
    console.log(id, status, code);
    response.writeHead(code).end();
  } catch {
    response.writeHead(400).end();
  }
}).listen(3102, '127.0.0.1', () => console.log('Webhook receiver listening on http://127.0.0.1:3102'));
