// ───── TEST DATABASE RULE ──────────────────────────────

export const TEST_DATABASE_SUFFIX = '_test';

export const isTestDatabaseName = (name: unknown): name is string =>
  typeof name === 'string' && name.endsWith(TEST_DATABASE_SUFFIX);

/** Throw an Error that names the database when its name does not end in "_test". */
export const assertTestDatabaseName = (name: unknown): string => {
  if (!isTestDatabaseName(name)) {
    throw new Error(
      `Refusing database "${String(name)}": its name does not end in "${TEST_DATABASE_SUFFIX}".`,
    );
  }

  return name;
};
