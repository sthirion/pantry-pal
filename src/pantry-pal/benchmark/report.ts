import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATASET, LIVE_ITEMS, SEED_VERSION } from './dataset.js';
import type { SampleCounts, WorkflowResult } from './runner.js';
import { PROTOCOL } from './stats.js';

export interface Environment {
  cpu: string;
  logicalCpus: number;
  ramGiB: number;
  os: string;
  node: string;
  /** Recorded by the browser workflows. */
  chromium: string | null;
  commit: string;
  /** True when tracked or untracked files differ from that commit. */
  uncommittedChanges: boolean;
  dateUtc: string;
  [extra: string]: unknown;
}

function git(repoRoot: string, args: string[]): string {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
}

/** Deliberately without user name, host name, addresses or paths. */
export function readEnvironment(repoRoot: string): Environment {
  return {
    cpu: os.cpus()[0]?.model.trim() ?? 'unknown',
    logicalCpus: os.cpus().length,
    ramGiB: Math.round(os.totalmem() / 1024 ** 3),
    os: `${os.type()} ${os.release()} ${os.arch()}`,
    node: process.version,
    chromium: null,
    commit: git(repoRoot, ['rev-parse', 'HEAD']),
    uncommittedChanges: git(repoRoot, ['status', '--porcelain']) !== '',
    dateUtc: new Date().toISOString(),
  };
}

/** An error message without absolute paths of this machine. */
export function redact(text: string, roots: [string, string][]): string {
  let result = text;
  for (const [root, label] of roots) {
    // Messages may spell a Windows path with either separator, raw or as a file URL.
    for (const form of [root, root.replaceAll('\\', '/')]) {
      result = result.replaceAll(form, label);
    }
  }
  return result;
}

export function writeResults(
  file: string,
  results: {
    environment: Environment;
    counts: SampleCounts;
    workflows: WorkflowResult[];
    /** Workflow ids of the approved set that this invocation did not measure. */
    notMeasured: string[];
  },
): void {
  const { counts } = results;
  const document = {
    conformsToProtocol:
      counts.runs >= PROTOCOL.runs &&
      counts.warmups === PROTOCOL.warmups &&
      counts.samples === PROTOCOL.samples &&
      results.notMeasured.length === 0,
    thresholds: 'Planning thresholds for this machine and dataset only.',
    environment: results.environment,
    dataset: {
      seedVersion: SEED_VERSION,
      households: 2,
      liveItems: LIVE_ITEMS,
      ...DATASET,
    },
    method: {
      ...counts,
      median: 'mean of the two middle samples',
      p95: 'nearest rank',
      serverTimeoutMs: PROTOCOL.serverTimeoutMs,
      browserTimeoutMs: PROTOCOL.browserTimeoutMs,
      server:
        'Built API, SQLite file, loopback HTTP; timed from sending the request to the full body, after one GET /api/me.',
      writeSamples:
        'Database files restored with the server stopped, so each sample measures a newly started process.',
      browser: `Built frontend in headless Chromium, ${PROTOCOL.device} emulation, ${PROTOCOL.cpuThrottle}x CPU throttle on the timed part; every sample launches a browser on a restored profile. Timed in the page up to the first painted frame after the end condition.`,
      offlineSequence: `W10: all queued adds, then all cross-offs, entered through the UI while offline without CPU throttle; online ${PROTOCOL.reconnectAfterMs} ms after the first failed send, after ${PROTOCOL.offlineAttempts} failed attempts; outbox polled every ${PROTOCOL.outboxPollMs} ms. The running backoff wait is part of the time; firstResendMs is the time from online to the first resend.`,
    },
    notMeasured: results.notMeasured,
    workflows: results.workflows,
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(document, null, 2)}\n`);
}
