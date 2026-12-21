import { defineConfig } from '@playwright/test';

/**
 * Run the existing Playwright specs on LambdaTest's cloud grid.
 *
 * Credentials (never committed):
 *   LT_USERNAME      LambdaTest username
 *   LT_ACCESS_KEY    LambdaTest access key  (https://accounts.lambdatest.com/security)
 *
 * Target:
 *   LT_BASE_URL          URL the cloud browser should open. Defaults to
 *                        http://localhost:3000, which only works when the
 *                        LambdaTest tunnel is running on this machine:
 *                          LT_USERNAME=... LT_ACCESS_KEY=... LT_TUNNEL=true npm run test:e2e:lambdatest
 *                        (tunnel binary: https://www.lambdatest.com/support/docs/lambda-tunnel-modifiers/)
 *   LT_PLATFORM          e.g. "Windows 11", "macOS Ventura"
 *   LT_BROWSER           Chrome | Microsoft Edge | FireFox | WebKit
 *   LT_BROWSER_VERSION   default "latest"
 *   LT_BUILD             build name shown on the LambdaTest dashboard
 *
 * Run: npm run test:e2e:lambdatest
 *
 * No `webServer` here on purpose: the browser is in LambdaTest's cloud, so it
 * cannot start (or reach) a server we spawn locally unless the tunnel is up.
 */
const user = process.env.LT_USERNAME;
const accessKey = process.env.LT_ACCESS_KEY;

if (!user || !accessKey) {
  throw new Error(
    'LambdaTest needs LT_USERNAME and LT_ACCESS_KEY. Get them at https://accounts.lambdatest.com/security',
  );
}

const capabilities = {
  browserName: process.env.LT_BROWSER ?? 'Chrome',
  browserVersion: process.env.LT_BROWSER_VERSION ?? 'latest',
  'LT:Options': {
    platform: process.env.LT_PLATFORM ?? 'Windows 11',
    build: process.env.LT_BUILD ?? 'NuCRM E2E',
    name: process.env.LT_TEST_NAME ?? 'NuCRM Playwright suite',
    user,
    accessKey,
    network: true,
    video: true,
    console: true,
    tunnel: process.env.LT_TUNNEL === 'true',
  },
};

const wsEndpoint = `wss://cdp.lambdatest.com/playwright?capabilities=${encodeURIComponent(
  JSON.stringify(capabilities),
)}`;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 1,
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report-lambdatest' }],
  ],
  use: {
    baseURL: process.env.LT_BASE_URL ?? 'http://localhost:3000',
    connectOptions: { wsEndpoint },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
});
