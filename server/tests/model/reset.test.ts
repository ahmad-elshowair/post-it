import { describe, expect, it } from 'vitest';
import { queryOne, queryRows, resetDatabase, useTestDatabase } from '../helpers/db.js';
import { createUser } from '../helpers/fixtures.js';
import { listCommittedMigrations } from '../helpers/preflight.js';

// ───── DATABASE RESET & TIME ZONE ──────────────────────────────

useTestDatabase();

const PRESERVED_TABLES = ['roles', 'permissions', 'role_permissions', 'migrations'] as const;

const quoteIdentifier = (identifier: string): string => `"${identifier.replace(/"/g, '""')}"`;

describe('resetDatabase()', () => {
  it('empties every application table and preserves the RBAC seed rows and the migrations', async () => {
    const tables = await queryRows<{ tablename: string }>(
      `SELECT tablename
       FROM pg_tables
       WHERE schemaname = 'public'
       ORDER BY tablename`,
    );

    const applicationTables = tables
      .map((row) => row.tablename)
      .filter((name) => !(PRESERVED_TABLES as readonly string[]).includes(name));

    expect(applicationTables.length).toBeGreaterThan(0);

    for (const table of applicationTables) {
      const row = await queryOne<{ count: number }>(
        `SELECT count(*)::int AS count FROM ${quoteIdentifier(table)}`,
      );
      expect(row?.count, `${table} should be empty after resetDatabase()`).toBe(0);
    }

    const rolesCount = await queryOne<{ count: number }>(
      'SELECT count(*)::int AS count FROM roles',
    );
    const permissionsCount = await queryOne<{ count: number }>(
      'SELECT count(*)::int AS count FROM permissions',
    );
    const rolePermissionsCount = await queryOne<{ count: number }>(
      'SELECT count(*)::int AS count FROM role_permissions',
    );

    expect(rolesCount?.count).toBe(5);
    expect(permissionsCount?.count).toBe(11);
    expect(rolePermissionsCount?.count).toBe(28);

    const migrationsCount = await queryOne<{ count: number }>(
      'SELECT count(*)::int AS count FROM migrations',
    );
    expect(migrationsCount?.count).toBe(listCommittedMigrations('migrations').length);
  });

  it('removes rows written before the reset', async () => {
    const user = await createUser();
    const before = await queryOne<{ user_id: string }>(
      'SELECT user_id FROM users WHERE user_id = $1',
      [user.user_id],
    );
    expect(before?.user_id).toBe(user.user_id);

    await resetDatabase();

    const after = await queryOne<{ user_id: string }>(
      'SELECT user_id FROM users WHERE user_id = $1',
      [user.user_id],
    );
    expect(after).toBeNull();
  });

  it('keeps both PostgreSQL and Node in UTC', async () => {
    const row = await queryOne<{ TimeZone: string }>('SHOW TimeZone');

    expect(row?.TimeZone).toBe('UTC');
    expect(process.env.TZ).toBe('UTC');
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('UTC');
  });
});
