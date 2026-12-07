// @ts-check
const { defineConfig, devices } = require('@playwright/test');

const port = Number(process.env.PORT) || 3000;

module.exports = defineConfig({
  testDir: './tests',
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${port}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  // Starts the API server for the test run. It needs DATABASE_URL in .env.
  webServer: {
    command: 'node src/server.js',
    url: `http://localhost:${port}/api/v1/health`,
    reuseExistingServer: true,
    timeout: 30_000,
  },
});
