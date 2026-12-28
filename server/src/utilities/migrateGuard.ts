import { existsSync, readFileSync } from 'node:fs';
import dotenv from 'dotenv';

// ───── MIGRATION GUARD ──────────────────────────────

// db-migrate prefers DATABASE_URL over database.json for every environment and loads server/.env into its own
// process, so that one variable can send a migration to a database nobody meant to touch.
export const DATABASE_URL_REFUSAL_MESSAGE = [
  'DATABASE_URL is set (in the shell, or in server/.env).',
  'db-migrate gives it priority over database.json and would migrate that database instead of the one database.json names.',
  'Unset it and run the command again.',
].join('\n');

/**
 * Nothing of the file is kept or repeated.
 * @returns whether it defines `DATABASE_URL`, an empty value included
 */
export const hasDatabaseUrlInEnvFile = (envFilePath: string): boolean =>
  existsSync(envFilePath) &&
  Object.hasOwn(dotenv.parse(readFileSync(envFilePath, 'utf8')), 'DATABASE_URL');

/**
 * Meant for the moment before db-migrate starts: past it, a refusal no longer precedes every connection.
 * @param envFilePath - an environment file that db-migrate would load as well; not read when omitted
 * @throws Error - `DATABASE_URL_REFUSAL_MESSAGE` when `env` defines the variable, an empty string included, or
 *   `envFilePath` does
 */
export const assertNoDatabaseUrl = (env: NodeJS.ProcessEnv, envFilePath?: string): void => {
  if (
    env.DATABASE_URL !== undefined ||
    (envFilePath !== undefined && hasDatabaseUrlInEnvFile(envFilePath))
  ) {
    throw new Error(DATABASE_URL_REFUSAL_MESSAGE);
  }
};
