import type { PoolClient, QueryResultRow } from 'pg';
import { afterAll, beforeEach } from 'vitest';
import pool from '../../src/database/pool.js';
import { assertTestDatabaseName } from '../../src/utilities/testDatabase.js';
import type { TResetTarget } from './types.js';

// ───── TEST DATABASE HELPERS ──────────────────────────────

const PRESERVED_TABLES = new Set(['roles', 'permissions', 'role_permissions', 'migrations']);
const ALLOWED_PROJECTS = new Set(['model', 'api']);

let zoneOverride: string | null = null;
let connectListenerAttached = false;
let cachedTruncateTables: string[] | null = null;

const attachConnectListener = (): void => {
  if (connectListenerAttached) {
    return;
  }
  connectListenerAttached = true;

  // Queued synchronously on the new client so it executes before any caller query.
  pool.on('connect', (client: PoolClient) => {
    // Only while a zoned read is on: between them a connection keeps the zone the application opened it
    // with, so a test can tell what that zone is.
    if (zoneOverride === null) {
      return;
    }
    void client.query('SELECT set_config($1, $2, false)', ['TimeZone', zoneOverride]);
  });
};

const quoteIdentifier = (identifier: string): string => `"${identifier.replace(/"/g, '""')}"`;

const loadTruncateTables = async (target: TResetTarget): Promise<string[]> => {
  if (cachedTruncateTables !== null) {
    return cachedTruncateTables;
  }

  const result = await target.query<{ tablename: string }>(
    `SELECT tablename
     FROM pg_tables
     WHERE schemaname = 'public'
     ORDER BY tablename`,
  );

  const tables = result.rows
    .map((row) => row.tablename)
    .filter((name) => !PRESERVED_TABLES.has(name));

  if (tables.length === 0) {
    throw new Error('No application tables found to truncate in the public schema');
  }

  cachedTruncateTables = tables;
  return tables;
};

/**
 * Truncate every application table in the public schema while preserving RBAC seed data and migrations.
 * Refuses any target whose database name does not end in `_test` before issuing any query.
 */
export async function resetDatabase(target: TResetTarget = pool): Promise<void> {
  assertTestDatabaseName(target.options.database);

  const tables = await loadTruncateTables(target);
  const quotedList = tables.map(quoteIdentifier).join(', ');
  await target.query(`TRUNCATE TABLE ${quotedList} RESTART IDENTITY CASCADE`);
}

/**
 * Refuses, before any reset, a file that runs in a Vitest project other than `model` or `api`: a mistyped
 * project pattern must fail the run, not move a database test into the parallel layer.
 */
export function useTestDatabase(): void {
  attachConnectListener();

  beforeEach(async (context) => {
    const projectName = context.task.file.projectName ?? 'unknown';

    if (!ALLOWED_PROJECTS.has(projectName)) {
      throw new Error(
        `${context.task.file.filepath} uses the database but runs in project "${projectName}"`,
      );
    }

    await resetDatabase();
  });

  afterAll(async () => {
    await pool.end();
  });
}

export async function queryOne<T extends QueryResultRow>(
  sql: string,
  params?: unknown[],
): Promise<T | null> {
  const result = await pool.query<T>(sql, params);
  return result.rows[0] ?? null;
}

export async function queryRows<T extends QueryResultRow>(
  sql: string,
  params?: unknown[],
): Promise<T[]> {
  const result = await pool.query<T>(sql, params);
  return result.rows;
}

/**
 * Close every idle connection, so that the next checkout opens a new one: the state of a pool left idle longer
 * than its idle timeout.
 */
export async function emptyPool(): Promise<void> {
  while (pool.idleCount > 0) {
    const client = await pool.connect();
    client.release(true);
  }
}

/**
 * Run `fn` with every newly opened pool connection configured to `zone`, holding existing idle
 * connections aside and destroying zoned connections afterwards.
 */
export async function withDatabaseTimeZone<T>(zone: string, fn: () => Promise<T>): Promise<T> {
  attachConnectListener();

  const heldClients: PoolClient[] = [];
  while (pool.idleCount > 0) {
    heldClients.push(await pool.connect());
  }

  zoneOverride = zone;

  try {
    return await fn();
  } finally {
    zoneOverride = null;

    while (pool.idleCount > 0) {
      const client = await pool.connect();
      client.release(true);
    }

    for (const client of heldClients) {
      client.release();
    }
  }
}
