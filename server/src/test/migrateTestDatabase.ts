import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import dotenv from 'dotenv';
import { loadTestEnvironment } from './env.js';
import { PreflightError, checkTestDatabase, listCommittedMigrations } from './preflight.js';

// What `pnpm run migrate:test` runs: the only command that changes the schema of the test database, and it can
// reach no other database.

// ───── WHAT THE COMMAND TOUCHES ──────────────────────────────

// The application's environment file, which db-migrate loads by itself.
const APPLICATION_ENV_FILE = '.env';

const MIGRATIONS_DIR = 'migrations';

// The environment of database.json, which reads TEST_PG_* and nothing else.
const MIGRATION_ENVIRONMENT = 'test';

// Resolved here, so that the run needs neither a shell nor the PATH.
const DB_MIGRATE_CLI: string = createRequire(import.meta.url).resolve('db-migrate/bin/db-migrate');

// ───── THE ONE REFUSAL BEFORE ANYTHING STARTS ──────────────────────────────

const DATABASE_URL_MESSAGE = [
  'DATABASE_URL is set (in the shell, or in server/.env).',
  'db-migrate gives it priority over database.json and would migrate that database instead of TEST_PG_DATABASE.',
  'Unset it and run the command again.',
].join('\n');

// The file is read for that one name, and nothing of it is repeated.
const applicationEnvDefinesDatabaseUrl = (): boolean =>
  existsSync(APPLICATION_ENV_FILE) &&
  Object.hasOwn(dotenv.parse(readFileSync(APPLICATION_ENV_FILE)), 'DATABASE_URL');

// ───── THE COMMAND ──────────────────────────────

// db-migrate gives DATABASE_URL priority over every environment of database.json, so the child never gets it.
const childEnvironment = (): NodeJS.ProcessEnv => {
  const environment = { ...process.env };

  delete environment.DATABASE_URL;

  return environment;
};

const migrate = (): boolean => {
  const run = spawnSync(process.execPath, [DB_MIGRATE_CLI, 'up', '-e', MIGRATION_ENVIRONMENT], {
    env: childEnvironment(),
    stdio: 'inherit',
  });

  if (run.error !== undefined) {
    console.error(`db-migrate could not be started: ${run.error.message}`);
    return false;
  }

  if (run.status !== 0) {
    console.error(
      `db-migrate exited with code ${run.status ?? 'no code'}; the test database is not ready.`,
    );
    return false;
  }

  return true;
};

const main = async (): Promise<number> => {
  const settings = loadTestEnvironment();

  if (process.env.DATABASE_URL !== undefined || applicationEnvDefinesDatabaseUrl()) {
    console.error(DATABASE_URL_MESSAGE);
    return 1;
  }

  if (!migrate()) {
    return 1;
  }

  await checkTestDatabase(settings);

  console.log(
    `${settings.database} is ready (${listCommittedMigrations(MIGRATIONS_DIR).length} migrations)`,
  );

  return 0;
};

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof PreflightError) {
      console.error(`${error.problem.message}\nfix: ${error.problem.fixCommand}`);
    } else {
      console.error(error instanceof Error ? error.message : String(error));
    }

    process.exitCode = 1;
  },
);
