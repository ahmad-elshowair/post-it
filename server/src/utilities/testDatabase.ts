// ───── TEST DATABASE RULE ──────────────────────────────

export const TEST_DATABASE_SUFFIX = '_test';

/**
 * Tell whether a database name carries the suffix that marks a throwaway database.
 */
export const isTestDatabaseName = (name: unknown): name is string =>
  typeof name === 'string' && name.endsWith(TEST_DATABASE_SUFFIX);

/**
 * Return the name when it ends in "_test", and otherwise throw an error that names the rejected database.
 */
export const assertTestDatabaseName = (name: unknown): string => {
  if (!isTestDatabaseName(name)) {
    throw new Error(
      `Refusing database "${String(name)}": its name does not end in "${TEST_DATABASE_SUFFIX}".`,
    );
  }

  return name;
};
