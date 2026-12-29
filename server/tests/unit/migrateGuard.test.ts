import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DATABASE_URL_REFUSAL_MESSAGE,
  assertNoDatabaseUrl,
  hasDatabaseUrlInEnvFile,
} from '../../src/utilities/migrateGuard.js';

// ───── THE MIGRATION GUARD ──────────────────────────────

// A value no environment holds, so a failed assertion prints nothing that comes from one.
const SENTINEL_URL = 'postgres://sentinel.invalid/sentinel';

// The real server/.env is never read: every case that needs a file writes its own.
let scratchDir: string;

const envFile = (): string => join(scratchDir, '.env');

const absentFile = (): string => join(scratchDir, 'absent.env');

const writeEnvFile = (content: string): string => {
  writeFileSync(envFile(), content);
  return envFile();
};

beforeEach(() => {
  scratchDir = mkdtempSync(join(tmpdir(), 'post-it-migrate-guard-'));
});

afterEach(() => {
  rmSync(scratchDir, { recursive: true, force: true });
});

describe('assertNoDatabaseUrl', () => {
  it('names the variable and how to clear it, and no value', () => {
    expect(DATABASE_URL_REFUSAL_MESSAGE).toContain('DATABASE_URL');
    expect(DATABASE_URL_REFUSAL_MESSAGE).toMatch(/[Uu]nset/);
    expect(DATABASE_URL_REFUSAL_MESSAGE).not.toContain('sentinel');
  });

  it('refuses a value the environment defines', () => {
    expect(() => assertNoDatabaseUrl({ DATABASE_URL: SENTINEL_URL }, absentFile())).toThrow(
      DATABASE_URL_REFUSAL_MESSAGE,
    );
  });

  it('refuses an empty string as a defined value', () => {
    expect(() => assertNoDatabaseUrl({ DATABASE_URL: '' }, absentFile())).toThrow(
      DATABASE_URL_REFUSAL_MESSAGE,
    );
  });

  it('lets the command run when the environment does not define it', () => {
    expect(() => assertNoDatabaseUrl({ PATH: '/usr/bin' }, absentFile())).not.toThrow();
    expect(() => assertNoDatabaseUrl({})).not.toThrow();
  });

  it('refuses when the environment file defines it, with the environment clear', () => {
    const file = writeEnvFile(`OTHER=1\nDATABASE_URL=${SENTINEL_URL}\n`);

    expect(() => assertNoDatabaseUrl({}, file)).toThrow(DATABASE_URL_REFUSAL_MESSAGE);
  });

  it('refuses when the environment file defines it as an empty value', () => {
    const file = writeEnvFile('DATABASE_URL=\n');

    expect(hasDatabaseUrlInEnvFile(file)).toBe(true);
    expect(() => assertNoDatabaseUrl({}, file)).toThrow(DATABASE_URL_REFUSAL_MESSAGE);
  });

  it('lets the command run when the environment file only comments it out', () => {
    const file = writeEnvFile(`# DATABASE_URL=${SENTINEL_URL}\nOTHER=1\n`);

    expect(hasDatabaseUrlInEnvFile(file)).toBe(false);
    expect(() => assertNoDatabaseUrl({}, file)).not.toThrow();
  });

  it('lets the command run when the environment file does not exist', () => {
    expect(hasDatabaseUrlInEnvFile(absentFile())).toBe(false);
    expect(() => assertNoDatabaseUrl({}, absentFile())).not.toThrow();
  });

  it('checks the environment file only when one is named', () => {
    writeEnvFile(`DATABASE_URL=${SENTINEL_URL}`);

    expect(() => assertNoDatabaseUrl({})).not.toThrow();
  });
});
