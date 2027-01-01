export const PROTOCOL = {
  runs: 3,
  warmups: 5,
  samples: 30,
  serverTimeoutMs: 10_000,
  browserTimeoutMs: 60_000,
  cpuThrottle: 4,
  device: 'Pixel 7',
  /** Setup waits until the page had no DOM change and no long task for this long. */
  quietMs: 500,
  outboxPollMs: 50,
  /** W10 goes online this long after the first failed send, between the retries at 7 s and 15 s. */
  reconnectAfterMs: 11_000,
  /** Sends that fail before then: at 0, 1, 3 and 7 s. */
  offlineAttempts: 4,
} as const;

export interface RunStats {
  medianMs: number;
  p95Ms: number;
}

export interface Range {
  min: number;
  max: number;
}

export type Verdict =
  | 'bottleneck'
  | 'within threshold'
  | 'unstable'
  | 'no baseline';

function sortedCopy(samples: readonly number[]): number[] {
  if (samples.length === 0) throw new Error('No samples.');
  return [...samples].sort((a, b) => a - b);
}

export function median(samples: readonly number[]): number {
  const sorted = sortedCopy(samples);
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[half]!
    : (sorted[half - 1]! + sorted[half]!) / 2;
}

/** Nearest-rank 95th percentile: the 29th of 30 samples. */
export function p95(samples: readonly number[]): number {
  const sorted = sortedCopy(samples);
  // Integer arithmetic: 0.95 * n is not exact in floating point.
  return sorted[Math.ceil((sorted.length * 95) / 100) - 1]!;
}

export function range(values: readonly number[]): Range {
  return { min: Math.min(...values), max: Math.max(...values) };
}

/** Bottleneck only when the p95 of every one of the protocol's runs is over the threshold. */
export function verdict(
  p95PerRun: readonly number[],
  thresholdMs: number,
): Verdict {
  if (p95PerRun.length < PROTOCOL.runs) return 'no baseline';
  const over = p95PerRun.filter((value) => value > thresholdMs).length;
  if (over === 0) return 'within threshold';
  return over === p95PerRun.length ? 'bottleneck' : 'unstable';
}

function complete(
  reference: readonly number[],
  after: readonly number[],
): boolean {
  return reference.length >= PROTOCOL.runs && after.length >= PROTOCOL.runs;
}

/** Every after value is below the lowest reference value. */
export function isImproved(
  reference: readonly number[],
  after: readonly number[],
): boolean {
  return (
    complete(reference, after) && Math.max(...after) < Math.min(...reference)
  );
}

/**
 * Every after value is above the highest reference value. On a same-session re-measurement with and
 * without a change, the same rule confirms the regression.
 */
export function isRegression(
  reference: readonly number[],
  after: readonly number[],
): boolean {
  return (
    complete(reference, after) && Math.min(...after) > Math.max(...reference)
  );
}
