const base = require('./playwright.config');

// Browser performance tests: Chromium only (CDP metrics), one at a time so timings are not disturbed.
module.exports = {
  ...base,
  testDir: 'tests/perf',
  testMatch: '**/*.spec.js',
  workers: 1,
  retries: 0,
  timeout: 120000,
  // Windows' automatic proxy detection can hold the first request for 2.3 s (seen in a net log); that is this PC, not the app. (The headless shell ignores --no-proxy-server.)
  projects: [{ name: 'chromium', use: { ...base.projects[0].use, launchOptions: { args: ['--proxy-server=direct://'] } } }]
};
