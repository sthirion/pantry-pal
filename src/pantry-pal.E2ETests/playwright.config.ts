import { randomBytes } from 'node:crypto';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const port = 5199;
const origin = `http://127.0.0.1:${port}`;
// The server's database file. Workers inherit it.
const dbPath = (process.env.E2E_DB_PATH ??= join(
  tmpdir(),
  `pantry-pal-e2e-${port}.db`,
));
// Loopback control endpoint of the E2E server for history only its hourly pruning creates (src/server-database.ts). Workers inherit the token.
const controlPort = (process.env.E2E_CONTROL_PORT ??= '5197');
const controlToken = (process.env.E2E_CONTROL_TOKEN ??=
  randomBytes(24).toString('hex'));
const allProjects = [
  { name: 'chromium', use: { ...devices['Pixel 7'] } },
  { name: 'webkit', use: { ...devices['iPhone 14'] } },
];
const requestedProject = process.env.E2E_PLAYWRIGHT_PROJECT;
if (
  requestedProject &&
  !allProjects.some(({ name }) => name === requestedProject)
) {
  throw new Error(`Unknown E2E Playwright project: ${requestedProject}`);
}
const projects = requestedProject
  ? allProjects.filter(({ name }) => name === requestedProject)
  : allProjects;
// SQLite is a single-writer E2E server; cap concurrency to avoid starving browser actions.
const defaultWorkers = Math.max(
  1,
  Math.min(6, Math.floor(availableParallelism() / 2)),
);
const requestedWorkers = process.env.E2E_PLAYWRIGHT_WORKERS;
const workers = requestedWorkers ? Number(requestedWorkers) : defaultWorkers;
if (!Number.isInteger(workers) || workers < 1) {
  throw new Error('E2E_PLAYWRIGHT_WORKERS must be a positive integer.');
}
const seededWorkers = workers * projects.length;

// `server/start.mjs` starts the real API on a temporary SQLite database with seeded personas and
// serves the built frontend (run `npm run build` first). Specs that use src/fixtures.ts still mock
// `/api` in the browser; the journey specs (src/journeys.ts) talk to the real API.
export default defineConfig({
  testDir: './src',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  workers,
  // One retry in CI only; the test runner names every test that needed it. Local runs stay strict.
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: origin,
    trace: 'retain-on-failure',
  },
  projects,
  webServer: {
    command: 'node server/start.mjs',
    cwd: '.',
    env: {
      E2E_ORIGIN: origin,
      E2E_WORKERS: String(seededWorkers),
      E2E_DB_PATH: dbPath,
      E2E_CONTROL_PORT: controlPort,
      E2E_CONTROL_TOKEN: controlToken,
    },
    url: `${origin}/sign-in`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
