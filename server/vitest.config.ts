import testConfig from './src/test/runnerConfig.js';

// The two assignments are the first statements of this file: they reach the global setup and every worker,
// whatever the shell holds (V1). Everything else that configures the run lives in src/test/runnerConfig.ts,
// which the type check, lint and prettier cover.
process.env.NODE_ENV = 'test';
process.env.TZ = 'UTC';

export default { test: testConfig };
