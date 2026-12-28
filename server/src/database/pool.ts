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

export default pool;
