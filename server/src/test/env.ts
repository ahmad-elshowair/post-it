import { existsSync } from 'node:fs';
import dotenv from 'dotenv';
import { isTestDatabaseName } from '../utilities/testDatabase.js';
import type { TTestDatabaseSettings } from './types.js';

// ───── WHAT .env.test MUST DEFINE ──────────────────────────────

export const TEST_ENV_FILE = '.env.test';

/** The five variables of the test database connection. */
export const TEST_DATABASE_VARIABLES: readonly string[] = [
  'TEST_PG_HOST',
  'TEST_PG_PORT',
  'TEST_PG_USER',
  'TEST_PG_PASSWORD',
  'TEST_PG_DATABASE',
];

/** The ten variables the application reads without a default (FR-010). */
export const TEST_APPLICATION_VARIABLES: readonly string[] = [
  'PORT',
  'BASE_URL',
  'CLIENT_URL_DEV',
  'CLIENT_URL_PROD',
  'JWT_ACCESS_SECRET',
  'JWT_REFRESH_SECRET',
  'SALT_ROUNDS',
  'PEPPER',
  'ACCESS_TOKEN_EXPIRY',
  'REFRESH_TOKEN_EXPIRY',
];

// ───── LOADING .env.test ──────────────────────────────

/**
 * Load .env.test into the process environment and refuse to continue until it defines everything the suite needs.
 * Idempotent: every call loads the file again with `override: true`, so the file's values always win.
 * @returns the connection settings of the test database
 * @throws Error - whose message ends with the line of contracts/commands-and-exit-codes.md, section 4, that
 * names what to do: the file is missing, `NODE_ENV` is not `test`, a required variable is missing (every
 * missing name is listed), or the database name does not end in `_test`
 */
export const loadTestEnvironment = (): TTestDatabaseSettings => {
  if (!existsSync(TEST_ENV_FILE)) {
    throw new Error(
      `server/${TEST_ENV_FILE} is missing. Create it with the variables listed in server/TESTING.md. It is not committed.`,
    );
  }

  const loaded = dotenv.config({ path: TEST_ENV_FILE, override: true });

  if (loaded.error) {
    throw new Error(`server/${TEST_ENV_FILE} could not be loaded.`, { cause: loaded.error });
  }

  if (process.env.NODE_ENV !== 'test') {
    throw new Error(
      `NODE_ENV is "${process.env.NODE_ENV ?? 'unset'}", not "test". Run the suite with "pnpm test"; it sets NODE_ENV=test itself.`,
    );
  }

  const missing = [...TEST_DATABASE_VARIABLES, ...TEST_APPLICATION_VARIABLES].filter(
    (name) => process.env[name] === undefined,
  );

  if (missing.length > 0) {
    throw new Error(
      `Add the missing variables to server/${TEST_ENV_FILE}: ${missing.join(', ')}. The list is in server/TESTING.md.`,
    );
  }

  // The empty defaults are never used: the checks above have refused every absent variable.
  const database = process.env.TEST_PG_DATABASE ?? '';

  if (!isTestDatabaseName(database)) {
    throw new Error(
      `TEST_PG_DATABASE in server/${TEST_ENV_FILE} is "${database}". Set TEST_PG_DATABASE in server/${TEST_ENV_FILE} to a database whose name ends in "_test".`,
    );
  }

  return {
    host: process.env.TEST_PG_HOST ?? '',
    port: Number(process.env.TEST_PG_PORT),
    user: process.env.TEST_PG_USER ?? '',
    password: process.env.TEST_PG_PASSWORD ?? '',
    database,
  };
};
