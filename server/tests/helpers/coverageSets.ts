import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { ResolvedCoverageOptions } from 'vitest/node';
import type { TMeasuredSet } from './types.js';

// ───── MEASURED SETS ──────────────────────────────

// A file joins when tests for it exist and never leaves to make the coverage check pass. testDatabase.ts, the
// two cursor codecs and ssrfGuard.ts stay out.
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

// ───── THRESHOLDS ──────────────────────────────

type TCoverageThresholds = NonNullable<ResolvedCoverageOptions['thresholds']>;

type TPerFileThresholds = {
  statements: number;
  functions: number;
  branches: number;
  lines: number;
  perFile: true;
};

// One glob per layer, so that the runner names the set in a line.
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

const measuresPerFile = (threshold: number): TPerFileThresholds => ({
  statements: threshold,
  functions: threshold,
  branches: threshold,
  lines: threshold,
  perFile: true,
});

const buildCoverageThresholds = (sets: readonly TMeasuredSet[]): TCoverageThresholds => {
  const byGlob: Record<string, TPerFileThresholds> = {};

  for (const set of sets) {
    byGlob[toThresholdGlob(set.files)] = measuresPerFile(set.threshold);
  }

  return byGlob;
};

export const COVERAGE_THRESHOLDS: TCoverageThresholds = buildCoverageThresholds(MEASURED_SETS);

// ───── THE CHECK BEHIND THE THRESHOLDS ──────────────────────────────

/**
 * Name the measured files that are missing from a directory. A threshold whose file is missing enforces nothing.
 */
export const findMissingMeasuredFiles = (root: string): string[] =>
  MEASURED_SETS.flatMap((set) => set.files).filter((file) => !existsSync(join(root, file)));
