import { defineConfig, devices } from '@playwright/test';

/** E2E runs against the production build with a fresh in-memory database seeded with demo data. Run `npm run build` first. */
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:3100', trace: 'off' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
    command: 'node dist/server.js',
    url: 'http://localhost:3100/api/public/config',
    reuseExistingServer: false,
    timeout: 60_000,
    env: { PORT: '3100', PUBLIC_BASE_URL: 'http://localhost:3100', ENABLE_JOBS: 'false', SEED_DEMO_DATA: 'true', STORAGE_DIR: './storage-e2e', NODE_ENV: 'development' },
  },
});
