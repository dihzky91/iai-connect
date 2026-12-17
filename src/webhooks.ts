import { createHmac, randomUUID } from 'node:crypto';
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';

const callbackPattern = /^http:\/\/127\.0\.0\.1:3102\/webhooks\/[a-zA-Z0-9_-]+$/;
export const validCallback = (value: string) => callbackPattern.test(value);
const retrySeconds = [10, 60];

export async function recordWebhook(connection: PoolConnection, jobId: string, status: 'completed' | 'failed') {
  await connection.execute(
    `INSERT INTO gateway_webhook_events
       (id, application_id, revision, job_id, request_id, job_status, occurred_at, next_attempt_at)
     SELECT ?, links.application_id, config.revision, links.job_id, links.request_id, ?,
       UTC_TIMESTAMP(3), UTC_TIMESTAMP(3)
     FROM gateway_application_jobs links
     JOIN gateway_webhooks config ON config.application_id = links.application_id
     WHERE links.job_id = ?`,
    [randomUUID(), status, jobId],
  );
}

export async function drainWebhooks(db: Pool) {
  const claimId = randomUUID();
  await db.execute(
    `UPDATE gateway_webhook_events events
     LEFT JOIN gateway_webhooks config
       ON config.application_id = events.application_id AND config.revision = events.revision
     SET events.delivery_status = 'cancelled'
     WHERE events.delivery_status = 'pending' AND config.application_id IS NULL
       AND (events.claim_until IS NULL OR events.claim_until <= UTC_TIMESTAMP(3))`,
  );
  const [claim] = await db.execute<ResultSetHeader>(
    `UPDATE gateway_webhook_events SET claim_id = ?, claim_until = UTC_TIMESTAMP(3) + INTERVAL 1 MINUTE
     WHERE delivery_status = 'pending' AND next_attempt_at <= UTC_TIMESTAMP(3)
       AND (claim_until IS NULL OR claim_until <= UTC_TIMESTAMP(3))
     ORDER BY next_attempt_at, id LIMIT 5`,
    [claimId],
  );
  if (!claim.affectedRows) return;
  const [events] = await db.execute<RowDataPacket[]>(
    `SELECT events.*, DATE_FORMAT(occurred_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS occurredAt,
       config.callback_url, config.signing_secret
     FROM gateway_webhook_events events
     LEFT JOIN gateway_webhooks config
       ON config.application_id = events.application_id AND config.revision = events.revision
     WHERE events.claim_id = ?`,
    [claimId],
  );
  for (const event of events) {
    if (!event.callback_url || !validCallback(event.callback_url)) {
      await db.execute(
        `UPDATE gateway_webhook_events SET delivery_status = 'cancelled', claim_id = NULL, claim_until = NULL
         WHERE id = ? AND claim_id = ?`,
        [event.id, claimId],
      );
      continue;
    }
    const body = JSON.stringify({
      id: event.id,
      applicationId: event.application_id,
      jobId: event.job_id,
      requestId: event.request_id,
      status: event.job_status,
      occurredAt: event.occurredAt,
    });
    const signature = createHmac('sha256', event.signing_secret).update(body).digest('hex');
    let httpStatus: number | null = null;
    try {
      const response = await fetch(event.callback_url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-IAI-Signature': `sha256=${signature}` },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(3000),
      });
      httpStatus = response.status;
      await response.body?.cancel();
    } catch {}
    const attempt = Number(event.attempts) + 1;
    const delay = retrySeconds[attempt - 1];
    const delivered = httpStatus !== null && httpStatus >= 200 && httpStatus < 300;
    const retry = delay !== undefined && (httpStatus === null || httpStatus >= 500);
    const outcome = delivered ? 'delivered' : retry ? 'retry' : 'failed';
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [updated] = await connection.execute<ResultSetHeader>(
        `UPDATE gateway_webhook_events SET attempts = ?, delivery_status = ?, claim_id = NULL, claim_until = NULL,
           next_attempt_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL CAST(? AS SIGNED) SECOND)
         WHERE id = ? AND claim_id = ?`,
        [attempt, retry ? 'pending' : outcome, delay ?? 0, event.id, claimId],
      );
      if (updated.affectedRows) {
        await connection.execute(
          `INSERT INTO gateway_webhook_attempts (event_id, attempt_no, attempted_at, http_status, outcome)
           VALUES (?, ?, UTC_TIMESTAMP(3), ?, ?)`,
          [event.id, attempt, httpStatus, outcome],
        );
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
}
