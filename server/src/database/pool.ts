import { Pool } from 'pg';
import config from '../configs/config.js';
import { assertTestDatabaseName } from '../utilities/testDatabase.js';

// ───── POOL CONFIGURATION ──────────────────────────────

// FR-007: under test no pool is built for a database whose name lacks the suffix. The pool connects lazily,
// so this throw comes before any connection.
if (config.node_env === 'test') {
  assertTestDatabaseName(config.pg_database);
}

const pool = new Pool({
  user: config.pg_user,
  password: config.pg_password,
  host: config.pg_host,
  port: config.pg_port,
  database: config.pg_database,
  max: config.db_pool_max,
  connectionTimeoutMillis: config.db_connection_timeout_ms,
  idleTimeoutMillis: config.db_idle_timeout_ms,
  // So that now(), default values and comparisons mean the same instant on every connection, whatever the
  // database server's or the host's zone is.
  options: '-c TimeZone=UTC',
});

pool.on('error', (error: Error) => {
  console.error(
    JSON.stringify({
      level: 'error',
      message: 'Unexpected error on idle client',
      errorMessage: error.message,
    }),
  );
});

// ───── WARM-UP ──────────────────────────────

/**
 * Open one connection ahead of the first request. A failure is the caller's to report: the pool stays usable,
 * and the next request opens its own connection.
 */
export const warmPool = async (): Promise<void> => {
  const client = await pool.connect();

  try {
    await client.query('SELECT 1');
    client.release();
  } catch (error) {
    client.release(error instanceof Error ? error : true);
    throw error;
  }
};

export default pool;
