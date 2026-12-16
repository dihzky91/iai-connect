import type { Pool, PoolConnection } from 'mysql2/promise';

export const uuid = {
  type: 'string',
  pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
};
export const jobBody = {
  type: 'object',
  required: ['delaySeconds'],
  properties: { delaySeconds: { type: 'integer', minimum: 0, maximum: 86400 } },
};

export async function enqueueJob(db: Pool | PoolConnection, id: string, delaySeconds: number) {
  await db.execute(
    `INSERT INTO poc_jobs (id, available_at)
     VALUES (?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL CAST(? AS SIGNED) SECOND))
     ON DUPLICATE KEY UPDATE id = id`,
    [id, delaySeconds],
  );
}
