import testConfig from './src/test/runnerConfig.js';

// Assigned before anything else: the global setup and every worker must see them, whatever the shell holds.
process.env.NODE_ENV = 'test';
process.env.TZ = 'UTC';

// The rules themselves live under src/, where the type check, lint and prettier reach them.
export default { test: testConfig };
