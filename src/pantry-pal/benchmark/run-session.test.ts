import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startRunSession } from './run-session.js';
import type { Workflow } from './workflow.js';

/** Stands in for the built API: ready at once, and every sign-in succeeds. */
const STUB_SERVER = `
require('node:http')
  .createServer((request, response) => {
    response.setHeader('set-cookie', 'session=synthetic');
    response.end();
  })
  .listen(Number(process.env.PORT), process.env.HOST);
`;

let tmp: string;
let runDir: string;
let apiDir: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pantry-pal-run-test-'));
  runDir = path.join(tmp, 'run');
  apiDir = path.join(tmp, 'api');
  fs.mkdirSync(runDir);
  fs.cpSync(
    fileURLToPath(new URL('../drizzle', import.meta.url)),
    path.join(apiDir, 'drizzle'),
    { recursive: true },
  );
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const start = () =>
  startRunSession({
    runDir,
    apiDir,
    staticDir: tmp,
    signal: new AbortController().signal,
    recordEnvironment: () => {},
  });

describe('startRunSession', () => {
  it('removes the temporary data when the server does not start', async () => {
    const listeners = process.listenerCount('exit');

    await expect(start()).rejects.toThrow('The server exited at startup.');

    expect(fs.existsSync(runDir)).toBe(false);
    expect(process.listenerCount('exit')).toBe(listeners);
  });

  it('runs deferred cleanups, last first, and removes the data on close', async () => {
    fs.mkdirSync(path.join(apiDir, 'dist'));
    fs.writeFileSync(path.join(apiDir, 'dist', 'index.js'), STUB_SERVER);
    const session = await start();
    const context = await session.context({} as Workflow);
    const cleaned: string[] = [];
    context.defer(async () => void cleaned.push('first'));
    context.defer(async () => void cleaned.push('second'));
    await context.server.start();

    await session.close();

    expect(cleaned).toEqual(['second', 'first']);
    expect(fs.existsSync(runDir)).toBe(false);
    await expect(context.server.request('/api/health')).rejects.toThrow();
  });
});
