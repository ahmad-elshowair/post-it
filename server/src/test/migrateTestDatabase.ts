import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import dotenv from 'dotenv';
import { loadTestEnvironment } from './env.js';
import { PreflightError, checkTestDatabase, listCommittedMigrations } from './preflight.js';

// What `pnpm run migrate:test` runs. It is the only command that changes the schema of the test database,
// and it can reach no other database (FR-008).

// ───── WHAT THE COMMAND TOUCHES ──────────────────────────────

/** The environment file of the application, which db-migrate loads by itself. */
const APPLICATION_ENV_FILE = '.env';

/** The directory the committed migrations are read from. */
const MIGRATIONS_DIR = 'migrations';

/** The environment of database.json, which reads TEST_PG_* and nothing else. */
const MIGRATION_ENVIRONMENT = 'test';

/** The command line of db-migrate, resolved here so the run needs neither a shell nor the PATH. */
const DB_MIGRATE_CLI: string = createRequire(import.meta.url).resolve('db-migrate/bin/db-migrate');

// ───── THE ONE REFUSAL BEFORE ANYTHING STARTS ──────────────────────────────

const DATABASE_URL_MESSAGE = [
  'DATABASE_URL is set (in the shell, or in server/.env).',
  'db-migrate gives it priority over database.json and would migrate that database instead of TEST_PG_DATABASE.',
  'Unset it and run the command again.',
].join('\n');

/**
 * Tell whether the application's environment file holds a DATABASE_URL entry, whatever its value.
 * The file is read for that one name and nothing of it is repeated.
 */
const applicationEnvDefinesDatabaseUrl = (): boolean =>
  existsSync(APPLICATION_ENV_FILE) &&
  Object.hasOwn(dotenv.parse(readFileSync(APPLICATION_ENV_FILE)), 'DATABASE_URL');

// ───── THE CHILD PROCESS ──────────────────────────────

/** Hand db-migrate the loaded variables, and never DATABASE_URL. */
const childEnvironment = (): NodeJS.ProcessEnv => {
  const environment = { ...process.env };

  delete environment.DATABASE_URL;

  return environment;
};

/**
 * Apply the committed migrations to the test database through the `test` environment of database.json.
 * @returns whether db-migrate exited with code 0
 */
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

// ───── THE COMMAND ──────────────────────────────

/**
 * Prepare the test database and report whether it is ready.
 * @returns the exit code: 0 only when the database holds exactly the committed migrations
 * @throws Error - from the environment file, the preflight, or the migration itself
 */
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
