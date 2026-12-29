import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { inspect } from 'node:util';
import cron from 'node-cron';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SerializedError, TaskOptions, TestModuleState, TestResult } from 'vitest/node';
import type { Request, Response } from 'express';
import { assertTestDatabaseName, isTestDatabaseName } from '../../src/utilities/testDatabase.js';
import {
  COVERAGE_THRESHOLDS,
  MEASURED_SETS,
  findMissingMeasuredFiles,
} from '../helpers/coverageSets.js';
import { resetDatabase } from '../helpers/db.js';
import { failClosedReporter, findUnexecutedTests } from '../helpers/failClosedReporter.js';
import fakeClient, { redisFake } from '../helpers/fakes/redis.js';
import type { TResetTarget } from '../helpers/types.js';

// ───── THE DATABASE NAME RULE ──────────────────────────────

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

// ───── THE TEST-MODE SEAMS OF THE PRODUCTION MODULES ──────────────────────────────

// Every case loads its module again, so it reads the environment of its own run and not of an earlier import.
describe('the test-mode seams of the production modules', () => {
  const recordingTarget = <T extends object>(): { target: T; touches: string[] } => {
    const touches: string[] = [];
    const record = (trap: string, property: string | symbol): void => {
      touches.push(`${trap} ${String(property)}`);
    };

    const target = new Proxy({} as unknown as T, {
      get: (_target, property) => {
        record('get', property);
      },
      set: (_target, property) => {
        record('set', property);
        return true;
      },
      has: (_target, property) => {
        record('has', property);
        return false;
      },
      deleteProperty: (_target, property) => {
        record('delete', property);
        return true;
      },
    });

    return { target, touches };
  };

  const listenerCounts = (): Record<string, number> =>
    Object.fromEntries(
      process.eventNames().map((name) => [String(name), process.listenerCount(name)]),
    );

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('config.ts reads its five pg_* values from TEST_PG_* while PG_* hold other values', async () => {
    // Sentinels, not the values of either environment file: a failed assertion prints what it compares.
    vi.stubEnv('TEST_PG_PORT', '6432');
    vi.stubEnv('TEST_PG_HOST', 'test-host.invalid');
    vi.stubEnv('TEST_PG_USER', 'test-user');
    vi.stubEnv('TEST_PG_PASSWORD', 'test-password');
    vi.stubEnv('TEST_PG_DATABASE', 'post_it_sentinel_test');
    vi.stubEnv('PG_PORT', '7432');
    vi.stubEnv('PG_HOST', 'shell-host.invalid');
    vi.stubEnv('PG_USER', 'shell-user');
    vi.stubEnv('PG_PASSWORD', 'shell-password');
    vi.stubEnv('PG_DATABASE', 'post_it_shell_sentinel');
    vi.resetModules();

    const config = (await import('../../src/configs/config.js')).default;

    expect({
      pg_port: config.pg_port,
      pg_host: config.pg_host,
      pg_user: config.pg_user,
      pg_password: config.pg_password,
      pg_database: config.pg_database,
    }).toEqual({
      pg_port: 6432,
      pg_host: 'test-host.invalid',
      pg_user: 'test-user',
      pg_password: 'test-password',
      pg_database: 'post_it_sentinel_test',
    });
  });

  it('the pool refuses a database whose name lacks the suffix before it builds a pool, and names it', async () => {
    vi.stubEnv('TEST_PG_DATABASE', 'post_it_decoy');
    vi.resetModules();

    // The pool itself is kept out of the assertions: a failure would print its options, which hold how to connect.
    const outcome = await import('../../src/database/pool.js').then(
      () => 'the pool module loaded',
      (error: unknown) => error,
    );

    expect(outcome).toBeInstanceOf(Error);
    expect(String(outcome)).toContain('post_it_decoy');
  });

  it('the pool is built for the database TEST_PG_DATABASE names when it ends in the suffix', async () => {
    vi.stubEnv('TEST_PG_DATABASE', 'post_it_sentinel_test');
    vi.resetModules();

    const pool = (await import('../../src/database/pool.js')).default;

    expect(pool.options.database).toBe('post_it_sentinel_test');

    await pool.end();
  });

  it('a limiter built by createRateLimiter lets the request through and touches neither side of it', async () => {
    vi.resetModules();

    const { createRateLimiter } = await import('../../src/middlewares/rateLimiter.js');
    const buildOptions = vi.fn(() => {
      throw new Error('test mode must not build the options of a limiter');
    });
    const request = recordingTarget<Request>();
    const response = recordingTarget<Response>();
    const next = vi.fn();

    createRateLimiter(buildOptions)(request.target, response.target, next);

    expect(next).toHaveBeenCalledExactlyOnceWith();
    expect(request.touches).toEqual([]);
    expect(response.touches).toEqual([]);
    expect(buildOptions).not.toHaveBeenCalled();
  });

  it('importing the application calls no listen, starts no scheduled job and registers no process handler', async () => {
    vi.resetModules();

    // Loaded here, after the reset, so that the application would import this very instance.
    const scheduledTasks = await import('../../src/utilities/scheduledTasks.js');

    // Each spy refuses instead of recording a call to report: the arguments of a real call are values of the
    // environment, such as the port, and must not reach the output.
    const refuse = (action: string) => () => {
      throw new Error(`importing the application ${action}`);
    };

    vi.spyOn(express.application, 'listen').mockImplementation(refuse('called listen()'));
    vi.spyOn(process, 'on').mockImplementation(refuse('registered a process handler'));
    vi.spyOn(scheduledTasks, 'scheduledTokenCleanup').mockImplementation(
      refuse('started the token cleanup'),
    );
    vi.spyOn(scheduledTasks, 'scheduledLinkPreviewEviction').mockImplementation(
      refuse('started the link preview eviction'),
    );

    // The state is read as well, so that a job started by any other call is caught, and so is a handler added
    // with addListener(), which never passes through on().
    const scheduledBefore = cron.getTasks().size;
    const listenersBefore = listenerCounts();

    await expect(import('../../src/app.js')).resolves.toBeDefined();

    expect(cron.getTasks().size).toBe(scheduledBefore);
    expect(listenerCounts()).toEqual(listenersBefore);
  });
});

// ───── WHERE THIS FILE RUNS ──────────────────────────────

it('the suite setup tests run in the setup project, before every other file', (context) => {
  expect(context.task.file.projectName).toBe('setup');
});

// ───── THE MODULE FAKES ──────────────────────────────

// The setup file registered the fake before this file was loaded, so the import below never reaches Redis.
// The client is this file's own import of the fake, not a fresh one: a case that reset the modules before this one
// makes a fresh import a new instance, while the replaced module keeps the instance the setup file handed out.
it('every importer of the Redis module receives the fake client itself, never a copy', async () => {
  const replaced = await import('../../src/database/redis.js');

  expect(
    replaced.default,
    'every importer of the Redis module must receive the fake client itself, not a copy of it',
  ).toBe(fakeClient);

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
  const fake = await import('../helpers/fakes/redis.js');
  const scanStream = Reflect.get(fake.default, 'scanStream') as () => never;

  expect(() => scanStream()).toThrow('redisFake does not implement "scanStream"');
  expect(Reflect.get(fake.default, 'then')).toBeUndefined();
  expect(Reflect.get(fake.default, 'toJSON')).toBeUndefined();
  await expect(Promise.resolve(fake.default)).resolves.toBe(fake.default);
  expect(() => JSON.stringify(fake.default)).not.toThrow();
  expect(() => inspect(fake.default)).not.toThrow();
  expect(() => String(fake.default)).not.toThrow();
});

// ───── THE FAIL-CLOSED VERDICT ──────────────────────────────

const makeReportedTest = (
  fullName: string,
  mode: TaskOptions['mode'],
  state: TestResult['state'],
) => ({ fullName, options: { mode }, result: () => ({ state }) });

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

// ───── THE LAYOUT OF THE TEST FILES ON DISK ──────────────────────────────

const MODEL_DIRECTORY = 'tests/model/';
const API_DIRECTORY = 'tests/api/';
const UNIT_DIRECTORY = 'tests/unit/';
const SUITE_TEST_FILE = 'tests/setup/suite.test.ts';

// Returns paths relative to server/ written with forward slashes.
const listFilesIn = (directory: string): string[] =>
  readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .map((entry) => `${directory}/${entry.split(sep).join('/')}`)
    .filter((file) => file.endsWith('.ts'));

const isDatabaseTestFile = (file: string): boolean =>
  (file.startsWith(MODEL_DIRECTORY) || file.startsWith(API_DIRECTORY)) && file.endsWith('.test.ts');

describe('the layout of the test files', () => {
  it('names every file under src/ or tests/ that ends in .spec.ts, because only *.test.ts is collected', () => {
    const specFiles = [...listFilesIn('src'), ...listFilesIn('tests')].filter((file) =>
      file.endsWith('.spec.ts'),
    );

    expect(specFiles, 'the runner collects *.test.ts only; rename each file').toEqual([]);
  });

  it('names every test file left under src/, because all tests live under tests/', () => {
    const strayTests = listFilesIn('src').filter((file) => file.endsWith('.test.ts'));

    expect(strayTests, 'move every *.test.ts file into tests/').toEqual([]);
  });

  it('names every model and API test file that does not call useTestDatabase()', () => {
    const withoutReset = listFilesIn('tests')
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
    const importers = listFilesIn('tests')
      .filter((file) => file.endsWith('.test.ts'))
      .filter((file) => !isDatabaseTestFile(file) && file !== SUITE_TEST_FILE)
      .filter((file) => poolSpecifier.test(readFileSync(file, 'utf8')));

    expect(importers, 'only a model or API test may import the pool').toEqual([]);
  });

  it('each test layer (model, api, unit) holds at least one test file', () => {
    const allTests = listFilesIn('tests').filter((file) => file.endsWith('.test.ts'));

    expect(allTests.some((file) => file.startsWith(MODEL_DIRECTORY))).toBe(true);
    expect(allTests.some((file) => file.startsWith(API_DIRECTORY))).toBe(true);
    expect(allTests.some((file) => file.startsWith(UNIT_DIRECTORY))).toBe(true);
  });
});

// ───── THE MIGRATION ENVIRONMENT OF THE TEST DATABASE ──────────────────────────────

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

// ───── THE MEASURED SETS ──────────────────────────────

const measuredFiles: readonly string[] = MEASURED_SETS.flatMap((set) => set.files);

const makeTree = (files: readonly string[]): string => {
  const root = mkdtempSync(join(tmpdir(), 'post-it-014-'));

  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), '');
  }

  return root;
};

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

    for (const [index, entry] of entries.entries()) {
      const set = MEASURED_SETS[index];
      const expected = set.perMetric ?? {
        statements: set.threshold,
        branches: set.threshold,
        functions: set.threshold,
        lines: set.threshold,
      };
      expect(Object.keys(entry).sort()).toEqual([
        'branches',
        'functions',
        'lines',
        'perFile',
        'statements',
      ]);
      expect(entry.perFile).toBe(true);
      expect({
        statements: entry.statements,
        branches: entry.branches,
        functions: entry.functions,
        lines: entry.lines,
      }).toEqual(expected);
    }
  });
});

// ───── THE DATABASE RESET GUARD ──────────────────────────────

describe('the database reset guard', () => {
  it('refuses to truncate a database whose name lacks the _test suffix before issuing any query', async () => {
    const query = vi.fn();
    const target: TResetTarget = {
      options: { database: 'post_it' },
      query: query as unknown as TResetTarget['query'],
    };

    await expect(resetDatabase(target)).rejects.toThrow('post_it');
    expect(query).not.toHaveBeenCalled();
  });
});
