import { median, p95, range, verdict } from './stats.js';
import type { Range, RunStats, Verdict } from './stats.js';
import type { RunContext, Workflow } from './workflow.js';

export interface SampleCounts {
  runs: number;
  warmups: number;
  samples: number;
}

export interface MeasuredRun extends RunStats {
  samplesMs: number[];
  /** W10 only, in the order of `samplesMs`: from `online` to the first resend. */
  firstResendMs?: number[];
}

export type WorkflowResult = {
  id: string;
  title: string;
  thresholdMs: number;
} & (
  | {
      status: 'measured';
      runs: MeasuredRun[];
      medianRangeMs: Range;
      p95RangeMs: Range;
      verdict: Verdict;
    }
  | { status: 'failed'; failure: string }
);

export interface RunSession {
  context: (workflow: Workflow) => Promise<RunContext>;
  close: () => Promise<void>;
}

/** Warm-ups then measured samples; any throwing sample discards them all. */
export async function measureWorkflow(
  workflow: Workflow,
  context: RunContext,
  counts: SampleCounts,
): Promise<MeasuredRun> {
  const session = await workflow.open(context);
  try {
    const samplesMs: number[] = [];
    const firstResendMs: number[] = [];
    for (let index = 0; index < counts.warmups + counts.samples; index += 1) {
      context.signal.throwIfAborted();
      const sample = await session.sample();
      const elapsed = typeof sample === 'number' ? sample : sample.elapsedMs;
      if (!Number.isFinite(elapsed) || elapsed < 0) {
        throw new Error('The sample returned no valid duration.');
      }
      if (index < counts.warmups) continue;
      samplesMs.push(elapsed);
      if (typeof sample !== 'number') firstResendMs.push(sample.firstResendMs);
    }
    return {
      medianMs: median(samplesMs),
      p95Ms: p95(samplesMs),
      samplesMs,
      ...(firstResendMs.length > 0 && { firstResendMs }),
    };
  } finally {
    await session.close?.();
  }
}

function summarize(
  workflow: Workflow,
  runs: MeasuredRun[],
  failure: string | undefined,
): WorkflowResult {
  const { id, title, thresholdMs } = workflow;
  if (failure !== undefined) {
    return { id, title, thresholdMs, status: 'failed', failure };
  }
  const p95s = runs.map((run) => run.p95Ms);
  return {
    id,
    title,
    thresholdMs,
    status: 'measured',
    runs,
    medianRangeMs: range(runs.map((run) => run.medianMs)),
    p95RangeMs: range(p95s),
    verdict: verdict(p95s, thresholdMs),
  };
}

/**
 * Measures every workflow in every run. A workflow that fails once gets no statistics at all and
 * is not attempted again; the others are still measured.
 */
export async function runBenchmark(options: {
  workflows: Workflow[];
  counts: SampleCounts;
  startRun: (run: number) => Promise<RunSession>;
  describeFailure: (error: unknown) => string;
  log: (message: string) => void;
}): Promise<WorkflowResult[]> {
  const { workflows, counts, startRun, describeFailure, log } = options;
  const runs = new Map<string, MeasuredRun[]>(
    workflows.map((workflow) => [workflow.id, []]),
  );
  const failures = new Map<string, string>();
  for (let run = 1; run <= counts.runs; run += 1) {
    const session = await startRun(run);
    try {
      for (const workflow of workflows) {
        if (failures.has(workflow.id)) continue;
        try {
          const context = await session.context(workflow);
          const measured = await measureWorkflow(workflow, context, counts);
          runs.get(workflow.id)!.push(measured);
          log(
            `run ${run} ${workflow.id}: median ${measured.medianMs.toFixed(1)} ms, p95 ${measured.p95Ms.toFixed(1)} ms`,
          );
        } catch (error) {
          failures.set(workflow.id, describeFailure(error));
          log(`run ${run} ${workflow.id} FAILED: ${failures.get(workflow.id)}`);
        }
      }
    } finally {
      await session.close();
    }
  }
  return workflows.map((workflow) =>
    summarize(workflow, runs.get(workflow.id)!, failures.get(workflow.id)),
  );
}
