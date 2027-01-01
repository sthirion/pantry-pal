import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { PROTOCOL } from './stats.js';

export const LOOPBACK = '127.0.0.1';
const READY_POLL_MS = 25;
const STDERR_TAIL = 2000;
/** Windows needs these to start Node; nothing that configures the app is inherited. */
const INHERITED_ENV = ['SystemRoot', 'TEMP', 'TMP', 'TMPDIR'];

export interface ServerSettings {
  /** The built API package (`dist/index.js` is started from here). */
  apiDir: string;
  dbPath: string;
  port: number;
  staticDir: string;
  authSecret: string;
  signal: AbortSignal;
}

export interface Reply {
  status: number;
  body: string;
  setCookies: string[];
  /** From sending the request until the whole body was received. */
  elapsedMs: number;
}

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  json?: unknown;
}

/** The whole child environment: an inherited `DB_PATH`, `VAPID_*` or `NODE_OPTIONS` never reaches it. */
export function serverEnvironment(
  settings: Omit<ServerSettings, 'apiDir' | 'signal'>,
  inherited: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of INHERITED_ENV) {
    if (inherited[name] !== undefined) env[name] = inherited[name];
  }
  return {
    ...env,
    DB_PATH: settings.dbPath,
    HOST: LOOPBACK,
    PORT: String(settings.port),
    PUBLIC_ORIGIN: `http://${LOOPBACK}:${settings.port}`,
    STATIC_DIR: settings.staticDir,
    BETTER_AUTH_SECRET: settings.authSecret,
  };
}

export async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, LOOPBACK, resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

/** The built API as a child process on loopback; restartable so a database snapshot can be put back. */
export class ApiServer {
  private child: ChildProcess | undefined;
  private agent: http.Agent | undefined;
  private stderr = '';

  constructor(private readonly settings: ServerSettings) {}

  get origin(): string {
    return `http://${LOOPBACK}:${this.settings.port}`;
  }

  async start(): Promise<void> {
    if (this.child) throw new Error('The server is already running.');
    this.settings.signal.throwIfAborted();
    this.stderr = '';
    const child = spawn(
      process.execPath,
      [path.join(this.settings.apiDir, 'dist', 'index.js')],
      {
        env: serverEnvironment(this.settings),
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    );
    child.stderr?.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-STDERR_TAIL);
    });
    child.on('error', (error) => {
      this.stderr += error.message;
    });
    this.child = child;
    this.agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

    const deadline = Date.now() + PROTOCOL.serverTimeoutMs;
    for (;;) {
      if (child.exitCode !== null || child.signalCode !== null) {
        await this.stop();
        throw new Error(`The server exited at startup. ${this.stderr}`);
      }
      try {
        const reply = await this.request('/api/health');
        // The child is checked again: another process could own the port.
        if (reply.status === 200 && child.exitCode === null) return;
      } catch {
        // Not listening yet.
      }
      if (Date.now() > deadline) {
        await this.stop();
        throw new Error('The server did not become ready in time.');
      }
      await sleep(READY_POLL_MS);
    }
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = undefined;
    this.agent?.destroy();
    this.agent = undefined;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<boolean>((resolve) =>
      child.once('exit', () => resolve(true)),
    );
    child.kill('SIGKILL');
    const timeout = new AbortController();
    const done = await Promise.race([
      exited,
      sleep(PROTOCOL.serverTimeoutMs, false, { signal: timeout.signal }),
    ]);
    timeout.abort();
    if (!done) throw new Error('The server process did not stop.');
  }

  /** Last resort for a process that is exiting and cannot wait. */
  kill(): void {
    this.child?.kill('SIGKILL');
  }

  request(route: string, options: RequestOptions = {}): Promise<Reply> {
    const body =
      options.json === undefined ? undefined : JSON.stringify(options.json);
    const signal = AbortSignal.any([
      this.settings.signal,
      AbortSignal.timeout(PROTOCOL.serverTimeoutMs),
    ]);
    return new Promise<Reply>((resolve, reject) => {
      const fail = (error: Error) =>
        reject(
          signal.aborted
            ? new Error(`${route} timed out or was interrupted.`)
            : error,
        );
      const started = performance.now();
      const request = http.request(
        {
          host: LOOPBACK,
          port: this.settings.port,
          path: route,
          method: options.method ?? 'GET',
          agent: this.agent,
          signal,
          headers: {
            ...(body !== undefined && {
              'content-type': 'application/json',
              'content-length': String(Buffer.byteLength(body)),
            }),
            ...options.headers,
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('error', fail);
          response.on('end', () => {
            const elapsedMs = performance.now() - started;
            resolve({
              status: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8'),
              setCookies: response.headers['set-cookie'] ?? [],
              elapsedMs,
            });
          });
        },
      );
      request.on('error', fail);
      request.end(body);
    });
  }
}
