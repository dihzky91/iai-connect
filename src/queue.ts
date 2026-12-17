import { randomUUID } from 'node:crypto';
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { recordWebhook } from './webhooks.js';

export const uuid = {
  type: 'string',
  pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
};
export const jobBody = {
  type: 'object',
  required: ['delaySeconds'],
  properties: { delaySeconds: { type: 'integer', minimum: 0, maximum: 86400 } },
};

export const jobStatus = `CASE
  WHEN jobs.completed_at IS NOT NULL THEN 'completed'
  WHEN jobs.failed_at IS NOT NULL THEN 'failed'
  WHEN jobs.claim_until > UTC_TIMESTAMP(3) THEN 'processing'
  ELSE 'pending'
END`;

export async function enqueueJob(db: Pool | PoolConnection, id: string, delaySeconds: number, failOnce = false) {
  await db.execute(
    `INSERT INTO poc_jobs (id, available_at, fail_once)
     VALUES (?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL CAST(? AS SIGNED) SECOND), ?)
     ON DUPLICATE KEY UPDATE id = id`,
    [id, delaySeconds, failOnce],
  );
}

export async function drainQueue(db: Pool, webhooksEnabled = false) {
  const claimId = randomUUID();
  const [claim] = await db.execute<ResultSetHeader>(
    `UPDATE poc_jobs SET claim_id = ?, claim_until = UTC_TIMESTAMP(3) + INTERVAL 1 MINUTE
     WHERE completed_at IS NULL AND failed_at IS NULL AND available_at <= UTC_TIMESTAMP(3)
       AND (claim_until IS NULL OR claim_until <= UTC_TIMESTAMP(3))
     ORDER BY available_at, id LIMIT 10`,
    [claimId],
  );
  if (!claim.affectedRows) return { completed: 0, failed: 0 };

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [jobs] = await connection.execute<RowDataPacket[]>(
      `SELECT id, attempt_count, fail_once FROM poc_jobs
       WHERE claim_id = ? AND claim_until > UTC_TIMESTAMP(3) FOR UPDATE`,
      [claimId],
    );
    let completed = 0;
    let failed = 0;
    for (const job of jobs) {
      const attempt = Number(job.attempt_count) + 1;
      const failure = job.fail_once && attempt === 1 ? 'simulated_failure' : null;
      await connection.execute(
        `INSERT INTO poc_job_attempts (job_id, attempt_no, finished_at, failure_reason)
         VALUES (?, ?, UTC_TIMESTAMP(3), ?)`,
        [job.id, attempt, failure],
      );
      await connection.execute(
        `UPDATE poc_jobs SET attempt_count = ?, claim_id = NULL, claim_until = NULL,
           completed_at = IF(?, NULL, UTC_TIMESTAMP(3)), failed_at = IF(?, UTC_TIMESTAMP(3), NULL)
         WHERE id = ?`,
        [attempt, Boolean(failure), Boolean(failure), job.id],
      );
      if (webhooksEnabled) await recordWebhook(connection, job.id, failure ? 'failed' : 'completed');
      if (failure) failed += 1;
      else completed += 1;
    }
    await connection.commit();
    return { completed, failed };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function retryJob(db: Pool, id: string) {
  const [result] = await db.execute<ResultSetHeader>(
    `UPDATE poc_jobs SET failed_at = NULL
     WHERE id = ? AND failed_at IS NOT NULL AND completed_at IS NULL`,
    [id],
  );
  return result.affectedRows > 0;
}
