import { readdirSync } from 'node:fs';
import { Client, DatabaseError } from 'pg';
import { assertTestDatabaseName } from '../../src/utilities/testDatabase.js';
import type { TPreflightProblem, TTestDatabaseSettings } from './types.js';

// The preflight only looks: it never creates, migrates or repairs anything.

// ───── PREFLIGHT ERROR ──────────────────────────────

export class PreflightError extends Error {
  readonly problem: TPreflightProblem;

  constructor(problem: TPreflightProblem, options?: ErrorOptions) {
    super(problem.message, options);
    this.name = 'PreflightError';
    this.problem = problem;
  }
}

// ───── FIXES ──────────────────────────────

// Fixed text, as contracts/commands-and-exit-codes.md, section 4, gives it: each names post_it_test, the
// database of the one-time setup, whatever database the run looks at.

const MIGRATE_COMMAND = 'pnpm run migrate:test';

const FIX_DATABASE_NAME =
  'Set TEST_PG_DATABASE in server/.env.test to a database whose name ends in "_test".';
const FIX_CREATE_DATABASE = `createdb post_it_test && ${MIGRATE_COMMAND}`;
const FIX_START_POSTGRESQL = `Start PostgreSQL, then run: ${MIGRATE_COMMAND}`;
const FIX_MIGRATE = MIGRATE_COMMAND;
const FIX_REBUILD = `Rebuild it: dropdb post_it_test && createdb post_it_test && ${MIGRATE_COMMAND}`;

// ───── HELPERS ──────────────────────────────

// Fail after this many milliseconds when PostgreSQL does not answer, so that a run always ends.
const CONNECT_TIMEOUT_MS = 5_000;

const MIGRATION_FILE = /^(\d{14}-.+)\.js$/;

const UNDEFINED_TABLE = '42P01';
const INVALID_CATALOG_NAME = '3D000';

// A refused connection arrives as an AggregateError whose own message is empty, so its causes are read.
const describe = (error: unknown): string => {
  if (error instanceof AggregateError) {
    return error.errors.map((cause: unknown) => describe(cause)).join('; ');
  }

  return error instanceof Error ? error.message : String(error);
};

// No message repeats the password.
const connectionProblem = (settings: TTestDatabaseSettings, error: unknown): TPreflightProblem => {
  // A PostgreSQL answer is a DatabaseError; anything else never reached the server.
  if (!(error instanceof DatabaseError)) {
    return {
      message: `PostgreSQL cannot be reached at ${settings.host}:${settings.port}: ${describe(error)}.`,
      fixCommand: FIX_START_POSTGRESQL,
    };
  }

  if (error.code === INVALID_CATALOG_NAME) {
    return {
      message: `The database "${settings.database}" does not exist.`,
      fixCommand: FIX_CREATE_DATABASE,
    };
  }

  if (error.code === '28000' || error.code === '28P01') {
    return {
      message: `PostgreSQL refused the user "${settings.user}" on "${settings.database}": ${error.message}`,
      fixCommand: `Check TEST_PG_USER and TEST_PG_PASSWORD in server/.env.test, then run: ${MIGRATE_COMMAND}.`,
    };
  }

  return {
    message: `PostgreSQL answered an error the preflight does not know on "${settings.database}": ${error.message}`,
    fixCommand: `Fix the cause above, then run: ${MIGRATE_COMMAND}.`,
  };
};

const assertDatabaseIsMigrated = async (client: Client, database: string): Promise<void> => {
  let applied: string[];

  try {
    const result = await client.query<{ name: string }>('SELECT name FROM migrations');
    applied = result.rows.map((row) => row.name.replace(/^\//, ''));
  } catch (error) {
    const noTable = error instanceof DatabaseError && error.code === UNDEFINED_TABLE;

    throw new PreflightError(
      {
        message: noTable
          ? `The database "${database}" holds no migrations table: nothing was migrated into it.`
          : `The migrations table of "${database}" could not be read: ${describe(error)}.`,
        fixCommand: FIX_MIGRATE,
      },
      { cause: error },
    );
  }

  const committed = listCommittedMigrations('migrations');
  const unknown = applied.filter((name) => !committed.includes(name));
  const missing = committed.filter((name) => !applied.includes(name));

  // A database that holds migrations of another checkout cannot be completed by migrating: rebuild it.
  if (unknown.length > 0) {
    throw new PreflightError({
      message: `The database "${database}" holds migrations this checkout does not have: ${unknown.join(', ')}.`,
      fixCommand: FIX_REBUILD,
    });
  }

  if (missing.length > 0) {
    throw new PreflightError({
      message: `The database "${database}" is missing migrations: ${missing.join(', ')}.`,
      fixCommand: FIX_MIGRATE,
    });
  }
};

// ───── THE PREFLIGHT ──────────────────────────────

/** List the committed migrations of a directory, by the name db-migrate stores, without the leading slash. */
export const listCommittedMigrations = (migrationsDir: string): string[] =>
  readdirSync(migrationsDir)
    .map((entry) => MIGRATION_FILE.exec(entry)?.[1])
    .filter((name): name is string => name !== undefined)
    .sort();

/**
 * Confirm that the test database answers and holds exactly the committed migrations.
 * @throws PreflightError - carrying what is wrong and the command that fixes it
 */
export const checkTestDatabase = async (settings: TTestDatabaseSettings): Promise<void> => {
  try {
    assertTestDatabaseName(settings.database);
  } catch (error) {
    throw new PreflightError(
      { message: `${describe(error)} ${FIX_DATABASE_NAME}`, fixCommand: FIX_DATABASE_NAME },
      { cause: error },
    );
  }

  const client = new Client({
    host: settings.host,
    port: settings.port,
    user: settings.user,
    password: settings.password,
    database: settings.database,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });

  try {
    await client.connect();
    await assertDatabaseIsMigrated(client, settings.database);
  } catch (error) {
    throw error instanceof PreflightError
      ? error
      : new PreflightError(connectionProblem(settings, error), { cause: error });
  } finally {
    // Closing must never hide the problem that was found.
    await client.end().catch(() => undefined);
  }
};
