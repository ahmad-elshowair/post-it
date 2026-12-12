import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { ResolvedCoverageOptions } from 'vitest/node';
import type { TMeasuredSet } from './types.js';

// ───── THE MEASURED SETS (FR-037) ──────────────────────────────

// The single list every threshold applies to. A file joins when tests for its behavior exist and never leaves
// to make the coverage check pass (FR-038). The pure modules this feature adds and ssrfGuard.ts stay out.

export const MEASURED_SETS: readonly TMeasuredSet[] = [
  {
    layer: 'utilities',
    files: [
      'src/utilities/pagination.ts',
      'src/utilities/extractHashtags.ts',
      'src/utilities/pgError.ts',
      'src/utilities/uploadValidation.ts',
    ],
    threshold: 90,
  },
  {
    layer: 'models',
    files: [
      'src/models/share.ts',
      'src/models/like.ts',
      'src/models/bookmark.ts',
      'src/models/message.ts',
    ],
    threshold: 80,
  },
  {
    layer: 'controllers',
    files: ['src/controllers/shares.controller.ts', 'src/controllers/message.controller.ts'],
    threshold: 70,
  },
];

// ───── THE THRESHOLDS THE RUNNER ENFORCES (FR-037, FR-038) ──────────────────────────────

/** What `test.coverage.thresholds` accepts. */
type TCoverageThresholds = NonNullable<ResolvedCoverageOptions['thresholds']>;

/** The four measures a layer enforces on every one of its files. */
type TPerFileThresholds = {
  statements: number;
  functions: number;
  branches: number;
  lines: number;
  perFile: true;
};

/**
 * Stand for a layer's files with one glob pattern, so the runner names the set in a line.
 */
const toThresholdGlob = (files: readonly string[]): string => {
  const namesByDirectory = new Map<string, string[]>();

  for (const file of files) {
    const directory = dirname(file);
    namesByDirectory.set(directory, [
      ...(namesByDirectory.get(directory) ?? []),
      basename(file, '.ts'),
    ]);
  }

  const groups = [...namesByDirectory].map(
    ([directory, names]) => `${directory}/{${names.join(',')}}.ts`,
  );

  return groups.length === 1 ? groups[0] : `{${groups.join(',')}}`;
};

/**
 * Name the four measures of one baseline, each enforced per file.
 */
const measuresPerFile = (threshold: number): TPerFileThresholds => ({
  statements: threshold,
  functions: threshold,
  branches: threshold,
  lines: threshold,
  perFile: true,
});

/**
 * Build one entry per layer of the measured sets, keyed by the glob that stands for its files.
 * @param sets - the measured sets
 * @returns the value of `test.coverage.thresholds`
 */
const buildCoverageThresholds = (sets: readonly TMeasuredSet[]): TCoverageThresholds => {
  const byGlob: Record<string, TPerFileThresholds> = {};

  for (const set of sets) {
    byGlob[toThresholdGlob(set.files)] = measuresPerFile(set.threshold);
  }

  return byGlob;
};

export const COVERAGE_THRESHOLDS: TCoverageThresholds = buildCoverageThresholds(MEASURED_SETS);

// ───── THE CHECK BEHIND THE THRESHOLDS (FR-038) ──────────────────────────────

/**
 * Name each file of the measured sets that is not on disk.
 * A threshold whose file is missing enforces nothing, so the suite setup tests fail on any name returned here.
 * @param root - the directory the paths of the measured sets are relative to
 * @returns the missing paths, in the order of the measured sets
 */
export const findMissingMeasuredFiles = (root: string): string[] =>
  MEASURED_SETS.flatMap((set) => set.files).filter((file) => !existsSync(join(root, file)));
