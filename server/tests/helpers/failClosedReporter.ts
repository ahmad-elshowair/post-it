import type {
  Reporter,
  SerializedError,
  TaskOptions,
  TestCase,
  TestModule,
  TestResult,
} from 'vitest/node';
import type { TPreflightProblem } from './types.js';

// ───── WHAT THE VERDICT READS ──────────────────────────────

// Narrowed on purpose: a real module satisfies each type, and suite.test.ts hand-builds one without a cast.
type TReportedTest = Pick<TestCase, 'fullName'> & {
  options: Pick<TaskOptions, 'mode'>;
  result: () => { state: TestResult['state'] };
};

type TReportedModule = Pick<TestModule, 'relativeModuleId' | 'state'> & {
  children: { allTests: () => Iterable<TReportedTest> };
};

// ───── THE VERDICT ──────────────────────────────

const unexecutedReason = (test: TReportedTest): string | null => {
  if (test.options.mode !== 'run') {
    return `it.${test.options.mode}`;
  }

  const state = test.result().state;

  if (state === 'skipped') {
    return 'skipped itself while running';
  }

  if (state !== 'passed' && state !== 'failed') {
    return `never finished (state: ${state})`;
  }

  return null;
};

/** List one line per test that did not execute and per module that did not finish, in the order given. */
export const findUnexecutedTests = (testModules: Iterable<TReportedModule>): string[] => {
  const lines: string[] = [];

  for (const testModule of testModules) {
    const state = testModule.state();

    if (state !== 'passed' && state !== 'failed') {
      lines.push(`${testModule.relativeModuleId}: the module did not finish (state: ${state})`);
    }

    for (const test of testModule.children.allTests()) {
      const reason = unexecutedReason(test);

      if (reason !== null) {
        lines.push(`${testModule.relativeModuleId} > ${test.fullName}: ${reason}`);
      }
    }
  }

  return lines;
};

// ───── THE LAST LINES ──────────────────────────────

const isCarriedProblem = (value: unknown): value is TPreflightProblem =>
  typeof value === 'object' &&
  value !== null &&
  'message' in value &&
  typeof value.message === 'string' &&
  'fixCommand' in value &&
  typeof value.fixCommand === 'string';

// A plain Error is shown as a stack trace shows it: its message alone.
const unhandledBlock = (error: SerializedError): string => {
  if (error.name === 'PreflightError' && isCarriedProblem(error.problem)) {
    return `${error.problem.message}\nfix: ${error.problem.fixCommand}`;
  }

  return error.name === undefined || error.name === 'Error'
    ? error.message
    : `${error.name}: ${error.message}`;
};

/**
 * Fail the run when any test did not execute.
 * This hook is the last output of a run, so every unhandled error is repeated after it: a run that could not
 * start then ends with its cause and the command that fixes it.
 */
export const failClosedReporter: Reporter = {
  onTestRunEnd(testModules, unhandledErrors, _reason) {
    const unexecuted = findUnexecutedTests(testModules);

    if (unexecuted.length > 0) {
      console.error(
        `\nFail closed: ${unexecuted.length} test(s) or module(s) did not execute. The exit code is 1.`,
      );

      for (const line of unexecuted) {
        console.error(line);
      }
    }

    for (const error of unhandledErrors) {
      console.error(`\n${unhandledBlock(error)}`);
    }

    if (unexecuted.length > 0 || unhandledErrors.length > 0) {
      process.exitCode = 1;
    }
  },
};
