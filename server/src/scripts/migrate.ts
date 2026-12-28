import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { assertNoDatabaseUrl } from '../utilities/migrateGuard.js';

// ───── DEVELOPMENT MIGRATIONS ──────────────────────────────

// What `pnpm run migrate:up` and `pnpm run migrate:down` run: db-migrate against the environment of database.json
// that `PG_*` names, and only while no DATABASE_URL can send it elsewhere.

// The application's environment file, which db-migrate loads by itself.
const APPLICATION_ENV_FILE = '.env';

const COMMANDS: ReadonlySet<string> = new Set(['up', 'down']);

// Resolved here, so that the run needs neither a shell nor the PATH.
const DB_MIGRATE_CLI: string = createRequire(import.meta.url).resolve('db-migrate/bin/db-migrate');

const USAGE = 'Usage: pnpm run migrate:up | pnpm run migrate:down';

const main = (): number => {
  const [command, ...extraArguments] = process.argv.slice(2);

  if (command === undefined || !COMMANDS.has(command) || extraArguments.length > 0) {
    console.error(USAGE);
    return 1;
  }

  // Before anything is spawned: the child would give DATABASE_URL priority over database.json.
  try {
    assertNoDatabaseUrl(process.env, APPLICATION_ENV_FILE);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  const run = spawnSync(process.execPath, [DB_MIGRATE_CLI, command], { stdio: 'inherit' });

  if (run.error !== undefined) {
    console.error(`db-migrate could not be started: ${run.error.message}`);
    return 1;
  }

  return run.status ?? 1;
};

process.exitCode = main();
