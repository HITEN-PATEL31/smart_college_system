import pg from 'pg';
import { config } from './config.js';

// Return NUMERIC as JS numbers (money/marks stay well inside double precision range here)
pg.types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));
// Keep DATE columns as plain 'YYYY-MM-DD' strings (no timezone shifting)
pg.types.setTypeParser(1082, (v) => v);
// BIGINT ids/counts fit in Number for this domain
pg.types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10)));

export const pool = new pg.Pool({
  connectionString: config.db.connectionString,
  max: config.db.max,
  idleTimeoutMillis: config.db.idleTimeoutMillis,
  connectionTimeoutMillis: config.db.connectionTimeoutMillis,
  statement_timeout: config.db.statementTimeoutMs,
  idle_in_transaction_session_timeout: config.db.statementTimeoutMs * 2,
  application_name: 'college-portal',
  keepAlive: true,
});
pool.on('error', (err) => console.error('[pg] idle client error', err.message));

export const query = (text, params) => pool.query(text, params);

const RETRYABLE = new Set(['40001', '40P01']); // serialization failure, deadlock

/**
 * Runs `fn(client)` inside a transaction. Rolls back on error and
 * transparently retries on serialization failures / deadlocks.
 */
export async function withTransaction(fn, { isolation = 'READ COMMITTED', retries = 3 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const client = await pool.connect();
    try {
      await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if (RETRYABLE.has(err.code) && attempt < retries) {
        await new Promise((r) => setTimeout(r, 20 * 2 ** attempt + Math.random() * 20));
        continue;
      }
      throw err;
    } finally {
      client.release();
    }
  }
}

export async function audit(actorId, action, entity, entityId, meta, client = pool) {
  await client
    .query('INSERT INTO audit_log (actor_id, action, entity, entity_id, meta) VALUES ($1,$2,$3,$4,$5)', [
      actorId ?? null,
      action,
      entity ?? null,
      entityId === undefined || entityId === null ? null : String(entityId),
      meta ? JSON.stringify(meta) : null,
    ])
    .catch((e) => console.error('[audit]', e.message));
}
