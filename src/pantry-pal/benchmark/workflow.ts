import type { Fixture } from './seed.js';
import type { ApiServer } from './server.js';

/** What one run gives every workflow. The runner restores the database before it opens each one. */
export interface RunContext {
  /** Temporary directory of this run; a workflow may create files and profiles under it. */
  runDir: string;
  dbPath: string;
  /** Stopped when `open` is called and stopped by the runner after `close`. */
  server: ApiServer;
  fixture: Fixture;
  /** The synthetic household A user. */
  credentials: { email: string; password: string };
  /** Session cookie of that user, signed in once per run before the database snapshot. */
  cookie: string;
  /** Stops the server and puts the signed-in, seeded database back. */
  restoreDatabase: () => Promise<void>;
  /** Aborted on Ctrl+C. */
  signal: AbortSignal;
  /** Cleanup that must happen even when the workflow fails, such as closing a browser. */
  defer: (cleanup: () => Promise<void>) => void;
  /** Adds a field to the recorded environment, such as the Chromium version. */
  recordEnvironment: (name: string, value: string) => void;
}

/** A duration in milliseconds, or W10's duration with its time to the first resend. */
export type Sample = number | { elapsedMs: number; firstResendMs: number };

export interface WorkflowSession {
  /**
   * Performs one operation from the workflow's start state and returns its duration in
   * milliseconds. It enforces the operation timeout itself and throws on any failure or
   * unexpected result, so nothing invalid is ever counted.
   */
  sample: () => Promise<Sample>;
  close?: () => Promise<void>;
}

export interface Workflow {
  id: string;
  title: string;
  /** Planning threshold for the p95; not a pass/fail gate. */
  thresholdMs: number;
  /** Prepares the workflow (start the server, open a browser, take profile snapshots). */
  open: (context: RunContext) => Promise<WorkflowSession>;
}
