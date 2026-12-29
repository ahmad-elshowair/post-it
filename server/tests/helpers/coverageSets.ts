import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { ResolvedCoverageOptions } from 'vitest/node';
import type { TMeasuredSet, TMetricThresholds } from './types.js';

// ───── MEASURED SETS ──────────────────────────────

// A file joins when tests for it exist and never leaves to make the coverage check pass. testDatabase.ts and
// ssrfGuard.ts stay out. Newly promoted files that sit below their layer baseline carry per-metric measured
// floors (rounded down) so every metric still ratchets upward and cannot regress.
export const MEASURED_SETS: readonly TMeasuredSet[] = [
  {
    layer: 'utilities',
    files: [
      'src/utilities/pagination.ts',
      'src/utilities/extractHashtags.ts',
      'src/utilities/pgError.ts',
      'src/utilities/uploadValidation.ts',
      'src/utilities/messageCursor.ts',
      'src/utilities/cursorValidation.ts',
      'src/utilities/migrateGuard.ts',
      'src/utilities/passwords.ts',
    ],
    threshold: 90,
  },
  {
    layer: 'utilities',
    files: ['src/utilities/activityCursor.ts'],
    threshold: 86,
    perMetric: { statements: 100, branches: 86, functions: 100, lines: 100 },
  },
  {
    layer: 'utilities',
    files: ['src/utilities/build-update-query.ts'],
    threshold: 83,
    perMetric: { statements: 94, branches: 83, functions: 100, lines: 94 },
  },
  {
    layer: 'utilities',
    files: ['src/utilities/auth-helpers.ts'],
    threshold: 66,
    perMetric: { statements: 88, branches: 66, functions: 87, lines: 88 },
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
    layer: 'models',
    files: ['src/models/auth.ts'],
    threshold: 77,
    perMetric: { statements: 83, branches: 77, functions: 100, lines: 85 },
  },
  {
    layer: 'models',
    files: ['src/models/post.ts'],
    threshold: 72,
    perMetric: { statements: 83, branches: 72, functions: 100, lines: 83 },
  },
  {
    layer: 'models',
    files: ['src/models/refreshToken.ts'],
    threshold: 71,
    perMetric: { statements: 72, branches: 87, functions: 85, lines: 71 },
  },
  {
    layer: 'models',
    files: ['src/models/user.ts'],
    threshold: 61,
    perMetric: { statements: 63, branches: 63, functions: 72, lines: 61 },
  },
  {
    layer: 'models',
    files: ['src/models/comments.ts'],
    threshold: 57,
    perMetric: { statements: 57, branches: 75, functions: 60, lines: 57 },
  },
  {
    layer: 'models',
    files: ['src/models/role.ts'],
    threshold: 45,
    perMetric: { statements: 45, branches: 45, functions: 54, lines: 47 },
  },
  {
    layer: 'models',
    files: ['src/models/tag.ts'],
    threshold: 29,
    perMetric: { statements: 32, branches: 33, functions: 63, lines: 29 },
  },
  {
    layer: 'models',
    files: ['src/models/follow.ts'],
    threshold: 22,
    perMetric: { statements: 22, branches: 25, functions: 28, lines: 22 },
  },
  {
    layer: 'controllers',
    files: [
      'src/controllers/shares.controller.ts',
      'src/controllers/message.controller.ts',
      'src/controllers/auth.controller.ts',
    ],
    threshold: 70,
  },
  {
    layer: 'controllers',
    files: ['src/controllers/posts.controller.ts'],
    threshold: 0,
    perMetric: { statements: 70, branches: 0, functions: 85, lines: 70 },
  },
  {
    layer: 'controllers',
    files: ['src/controllers/roles.controller.ts'],
    threshold: 57,
    perMetric: { statements: 77, branches: 57, functions: 62, lines: 77 },
  },
  {
    layer: 'controllers',
    files: ['src/controllers/bookmarks.controller.ts'],
    threshold: 0,
    perMetric: { statements: 65, branches: 0, functions: 66, lines: 65 },
  },
  {
    layer: 'controllers',
    files: ['src/controllers/users.controller.ts'],
    threshold: 57,
    perMetric: { statements: 60, branches: 75, functions: 57, lines: 60 },
  },
  {
    layer: 'controllers',
    files: ['src/controllers/likes.controller.ts'],
    threshold: 50,
    perMetric: { statements: 50, branches: 100, functions: 50, lines: 50 },
  },
  {
    layer: 'controllers',
    files: ['src/controllers/comments.controller.ts'],
    threshold: 0,
    perMetric: { statements: 42, branches: 0, functions: 28, lines: 44 },
  },
  {
    layer: 'middlewares',
    files: [
      'src/middlewares/auth.ts',
      'src/middlewares/auth/requirePermission.ts',
      'src/middlewares/validations/activityCursor.ts',
      'src/middlewares/validations/userAuth.ts',
    ],
    threshold: 70,
  },
  {
    layer: 'middlewares',
    files: ['src/middlewares/error.ts'],
    threshold: 53,
    perMetric: { statements: 94, branches: 53, functions: 100, lines: 94 },
  },
  {
    layer: 'middlewares',
    files: ['src/middlewares/rateLimiter.ts'],
    threshold: 20,
    perMetric: { statements: 40, branches: 20, functions: 21, lines: 51 },
  },
  {
    layer: 'routes',
    files: ['src/routes/apis/upload.routes.ts'],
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

  const groups = [...namesByDirectory].map(([directory, names]) =>
    names.length === 1 ? `${directory}/${names[0]}.ts` : `${directory}/{${names.join(',')}}.ts`,
  );

  return groups.length === 1 ? groups[0] : `{${groups.join(',')}}`;
};

const measuresPerFile = (threshold: number, perMetric?: TMetricThresholds): TPerFileThresholds => ({
  statements: perMetric?.statements ?? threshold,
  functions: perMetric?.functions ?? threshold,
  branches: perMetric?.branches ?? threshold,
  lines: perMetric?.lines ?? threshold,
  perFile: true,
});

const buildCoverageThresholds = (sets: readonly TMeasuredSet[]): TCoverageThresholds => {
  const byGlob: Record<string, TPerFileThresholds> = {};

  for (const set of sets) {
    byGlob[toThresholdGlob(set.files)] = measuresPerFile(set.threshold, set.perMetric);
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
