import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import type { SerializedError, TaskOptions, TestModuleState, TestResult } from 'vitest/node';
import { assertTestDatabaseName, isTestDatabaseName } from '../utilities/testDatabase.js';
import { COVERAGE_THRESHOLDS, MEASURED_SETS, findMissingMeasuredFiles } from './coverageSets.js';
import { failClosedReporter, findUnexecutedTests } from './failClosedReporter.js';
import { redisFake } from './fakes/redis.js';

// ───── THE DATABASE NAME RULE (FR-011a) ──────────────────────────────

describe('the test database rule', () => {
  it('rejects a name without the _test suffix', () => {
    const rejected: unknown[] = ['post_it', 'post_ittest', '', undefined, null, 42];

    for (const name of rejected) {
      expect(isTestDatabaseName(name)).toBe(false);
      expect(() => assertTestDatabaseName(name)).toThrow(Error);
    }
  });

  it('names the rejected database in its error', () => {
    expect(() => assertTestDatabaseName('post_it')).toThrow('post_it');
  });

  it('accepts a name with the suffix and returns it', () => {
    expect(isTestDatabaseName('post_it_test')).toBe(true);
    expect(isTestDatabaseName('scratch_test')).toBe(true);
    expect(assertTestDatabaseName('post_it_test')).toBe('post_it_test');
    expect(assertTestDatabaseName('scratch_test')).toBe('scratch_test');
  });
});

// ───── WHERE THIS FILE RUNS (FR-011) ──────────────────────────────

it('the suite setup tests run in the setup project, before every other file', (context) => {
  expect(context.task.file.projectName).toBe('setup');
});

// ───── THE MODULE FAKES (FR-033) ──────────────────────────────

// The setup file registered the fake before this file was loaded, so the import below never reaches Redis.
it('every importer of the Redis module receives the fake client itself, never a copy', async () => {
  const replaced = await import('../database/redis.js');
  const fake = await import('./fakes/redis.js');

  expect(
    replaced.default,
    'every importer of the Redis module must receive the fake client itself, not a copy of it',
  ).toBe(fake.default);

  // A copy of the fake module's exports would freeze the flag at its value of the moment of the copy.
  redisFake.setConnected(false);
  expect(
    replaced.isRedisConnected,
    'the connection flag must stay live: the factory returns the fake module itself, not a copy of its exports',
  ).toBe(false);
});

// The language and the test tools look up `then` and `toJSON` on any object. A throwing stub under either name
// goes off inside the message of a failed assertion that prints the client, and hides the failure that printed it.
it('an unknown command of the fake client throws by name, and no other lookup does', async () => {
  const fake = await import('./fakes/redis.js');
  const scanStream = Reflect.get(fake.default, 'scanStream') as () => never;

  expect(() => scanStream()).toThrow('redisFake does not implement "scanStream"');
  expect(Reflect.get(fake.default, 'then')).toBeUndefined();
  expect(Reflect.get(fake.default, 'toJSON')).toBeUndefined();
  await expect(Promise.resolve(fake.default)).resolves.toBe(fake.default);
  expect(() => JSON.stringify(fake.default)).not.toThrow();
  expect(() => inspect(fake.default)).not.toThrow();
  expect(() => String(fake.default)).not.toThrow();
});

// ───── THE FAIL-CLOSED VERDICT (FR-039) ──────────────────────────────

/** Build the part of a test case that the verdict reads. */
const makeReportedTest = (
  fullName: string,
  mode: TaskOptions['mode'],
  state: TestResult['state'],
) => ({ fullName, options: { mode }, result: () => ({ state }) });

/** Build the part of a test module that the verdict reads. */
const makeReportedModule = (
  relativeModuleId: string,
  state: TestModuleState,
  tests: ReturnType<typeof makeReportedTest>[] = [],
) => ({ relativeModuleId, state: () => state, children: { allTests: () => tests } });

describe('the fail-closed verdict', () => {
  it('names every test that is skipped, marked todo or focused, and nothing else', () => {
    const module = makeReportedModule('src/a.test.ts', 'passed', [
      makeReportedTest('suite > is skipped', 'skip', 'skipped'),
      makeReportedTest('suite > is todo', 'todo', 'skipped'),
      makeReportedTest('suite > is focused', 'only', 'passed'),
      makeReportedTest('suite > runs and passes', 'run', 'passed'),
      makeReportedTest('suite > runs and fails', 'run', 'failed'),
    ]);

    expect(findUnexecutedTests([module])).toEqual([
      'src/a.test.ts > suite > is skipped: it.skip',
      'src/a.test.ts > suite > is todo: it.todo',
      'src/a.test.ts > suite > is focused: it.only',
    ]);
  });

  it('names a test that skipped itself while running', () => {
    const module = makeReportedModule('src/b.test.ts', 'passed', [
      makeReportedTest('suite > skips itself', 'run', 'skipped'),
      makeReportedTest('suite > passes', 'run', 'passed'),
    ]);

    expect(findUnexecutedTests([module])).toEqual([
      'src/b.test.ts > suite > skips itself: skipped itself while running',
    ]);
  });

  it('names a test that never reached passed or failed', () => {
    const module = makeReportedModule('src/c.test.ts', 'pending', [
      makeReportedTest('suite > is still pending', 'run', 'pending'),
    ]);

    expect(findUnexecutedTests([module])).toEqual([
      'src/c.test.ts: the module did not finish (state: pending)',
      'src/c.test.ts > suite > is still pending: never finished (state: pending)',
    ]);
  });

  it('names a module that did not finish', () => {
    const modules = [
      makeReportedModule('src/d.test.ts', 'queued'),
      makeReportedModule('src/e.test.ts', 'skipped'),
    ];

    expect(findUnexecutedTests(modules)).toEqual([
      'src/d.test.ts: the module did not finish (state: queued)',
      'src/e.test.ts: the module did not finish (state: skipped)',
    ]);
  });

  it('returns nothing when every module finished and every test ran', () => {
    const modules = [
      makeReportedModule('src/f.test.ts', 'passed', [
        makeReportedTest('suite > passes', 'run', 'passed'),
      ]),
      makeReportedModule('src/g.test.ts', 'failed', [
        makeReportedTest('suite > fails', 'run', 'failed'),
      ]),
    ];

    expect(findUnexecutedTests(modules)).toEqual([]);
  });

  it('reads a test that sits inside a nested suite', () => {
    const module = makeReportedModule('src/h.test.ts', 'passed', [
      makeReportedTest('outer > inner > is skipped', 'skip', 'skipped'),
    ]);

    expect(findUnexecutedTests([module])).toEqual([
      'src/h.test.ts > outer > inner > is skipped: it.skip',
    ]);
  });
});

// ───── THE LAST LINES OF A RUN THAT DID NOT END CLEANLY ──────────────────────────────

/** Run the reporter once on hand-made unhandled errors; return what it printed and the exit code it left. */
const runReporter = (
  unhandledErrors: SerializedError[],
): { printed: string[]; exitCode: number | string | undefined } => {
  const printed = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const exitCodeBefore = process.exitCode;
  let exitCodeAfter: number | string | undefined;

  try {
    failClosedReporter.onTestRunEnd?.([], unhandledErrors, 'failed');
    exitCodeAfter = process.exitCode;

    return { printed: printed.mock.calls.map(([line]) => String(line)), exitCode: exitCodeAfter };
  } finally {
    printed.mockRestore();
    process.exitCode = exitCodeBefore;
  }
};

describe('the last lines of a failed run', () => {
  it('end a run that could not start with the problem and the command that fixes it', () => {
    const problem = {
      message: 'The database "post_it_absent_test" does not exist.',
      fixCommand: 'createdb post_it_test && pnpm run migrate:test',
    };

    expect(runReporter([{ name: 'PreflightError', message: problem.message, problem }])).toEqual({
      printed: [
        '\nThe database "post_it_absent_test" does not exist.\nfix: createdb post_it_test && pnpm run migrate:test',
      ],
      exitCode: 1,
    });
  });

  it('end a run that left an error unhandled with that error', () => {
    expect(runReporter([{ name: 'Error', message: 'left behind by a test' }])).toEqual({
      printed: ['\nleft behind by a test'],
      exitCode: 1,
    });
  });

  it('keep the name of an error that is not a plain Error', () => {
    expect(runReporter([{ name: 'TypeError', message: 'is not a function' }])).toEqual({
      printed: ['\nTypeError: is not a function'],
      exitCode: 1,
    });
  });

  it('say nothing more, and leave the exit code alone, when the run was clean', () => {
    expect(runReporter([])).toEqual({ printed: [], exitCode: undefined });
  });
});

// ───── THE LAYOUT OF THE TEST FILES ON DISK (FR-001, FR-016) ──────────────────────────────

const MODEL_DIRECTORY = 'src/models/';
const API_TEST_SUFFIX = '.api.test.ts';
const SUITE_TEST_FILE = 'src/test/suite.test.ts';

/** List every TypeScript file under src/, as a path from server/ written with forward slashes. */
const listSourceFiles = (): string[] =>
  readdirSync('src', { recursive: true, encoding: 'utf8' })
    .map((entry) => `src/${entry.split(sep).join('/')}`)
    .filter((file) => file.endsWith('.ts'));

/** Tell whether a test file belongs to one of the two layers that use the database. */
const isDatabaseTestFile = (file: string): boolean =>
  (file.startsWith(MODEL_DIRECTORY) && file.endsWith('.test.ts')) || file.endsWith(API_TEST_SUFFIX);

describe('the layout of the test files', () => {
  it('names every file under src/ that ends in .spec.ts, because only *.test.ts is collected', () => {
    const specFiles = listSourceFiles().filter((file) => file.endsWith('.spec.ts'));

    expect(specFiles, 'the runner collects *.test.ts only; rename each file').toEqual([]);
  });

  it('names every model and API test file that does not call useTestDatabase()', () => {
    const withoutReset = listSourceFiles()
      .filter(isDatabaseTestFile)
      .filter((file) => !readFileSync(file, 'utf8').includes('useTestDatabase('));

    expect(
      withoutReset,
      'a model or API test file must call useTestDatabase() once at the top',
    ).toEqual([]);
  });

  // This file is the one exception: its own case imports the pool to prove that the guard refuses it.
  it('names every other test file that imports the pool', () => {
    const poolSpecifier = /['"][^'"]*database\/pool(?:\.js)?['"]/;
    const importers = listSourceFiles()
      .filter((file) => file.endsWith('.test.ts'))
      .filter((file) => !isDatabaseTestFile(file) && file !== SUITE_TEST_FILE)
      .filter((file) => poolSpecifier.test(readFileSync(file, 'utf8')));

    expect(importers, 'only a model or API test may import the pool').toEqual([]);
  });
});

// ───── THE MIGRATION ENVIRONMENT OF THE TEST DATABASE (FR-008, FR-011b) ──────────────────────────────

/** The environments of server/database.json, each keyed by the name of its setting. */
type TDatabaseEnvironments = Record<string, Record<string, unknown>>;

describe('the test environment of database.json', () => {
  it('reads the five TEST_PG_* variables, each in the {"ENV": …} form, and nothing else', () => {
    const environments: TDatabaseEnvironments = JSON.parse(readFileSync('database.json', 'utf8'));
    const testEnvironment = environments.test;

    expect(testEnvironment).toEqual({
      driver: 'pg',
      port: { ENV: 'TEST_PG_PORT' },
      host: { ENV: 'TEST_PG_HOST' },
      user: { ENV: 'TEST_PG_USER' },
      password: { ENV: 'TEST_PG_PASSWORD' },
      database: { ENV: 'TEST_PG_DATABASE' },
    });
    expect(JSON.stringify(testEnvironment)).not.toMatch(/(^|[^A-Z_])PG_/);
    expect(testEnvironment).not.toHaveProperty('url');
  });
});

// ───── THE MEASURED SETS (FR-038) ──────────────────────────────

const measuredFiles: readonly string[] = MEASURED_SETS.flatMap((set) => set.files);

/** Make a throwaway directory under the system's temporary folder that holds one empty file at each path. */
const makeTree = (files: readonly string[]): string => {
  const root = mkdtempSync(join(tmpdir(), 'post-it-014-'));

  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), '');
  }

  return root;
};

/** Remove a throwaway directory, whatever the test did. */
const removeTree = (root: string): void => rmSync(root, { recursive: true, force: true });

describe('the measured sets', () => {
  it('findMissingMeasuredFiles returns nothing for a directory that holds every measured file', () => {
    const root = makeTree(measuredFiles);

    try {
      expect(findMissingMeasuredFiles(root)).toEqual([]);
    } finally {
      removeTree(root);
    }
  });

  it('findMissingMeasuredFiles names each measured file that is absent', () => {
    const absent = ['src/models/like.ts', 'src/controllers/message.controller.ts'];
    const root = makeTree(measuredFiles.filter((file) => !absent.includes(file)));

    try {
      expect(findMissingMeasuredFiles(root)).toEqual(absent);
    } finally {
      removeTree(root);
    }
  });

  it('names each measured file that is missing from this checkout', () => {
    expect(findMissingMeasuredFiles('.')).toEqual([]);
  });

  // Vitest enforces nothing when a thresholds entry is mis-shaped, so the shape itself is asserted here.
  it('COVERAGE_THRESHOLDS holds one entry per layer, each enforcing the four measures per file', () => {
    const entries = Object.values(COVERAGE_THRESHOLDS);

    expect(entries).toHaveLength(MEASURED_SETS.length);

    for (const entry of entries) {
      expect(Object.keys(entry).sort()).toEqual([
        'branches',
        'functions',
        'lines',
        'perFile',
        'statements',
      ]);
      expect(entry.perFile).toBe(true);
      expect([entry.functions, entry.branches, entry.lines]).toEqual([
        entry.statements,
        entry.statements,
        entry.statements,
      ]);
      expect(MEASURED_SETS.map((set) => set.threshold)).toContain(entry.statements);
    }
  });
});
