import { describe, expect, it, vi } from 'vitest';
import { runBenchmark } from './runner.js';
import type { RunContext, Sample, Workflow } from './workflow.js';

const context = { signal: new AbortController().signal } as RunContext;

function workflow(id: string, sample: () => Promise<Sample>) {
  const close = vi.fn(async () => {});
  const entry: Workflow = {
    id,
    title: id,
    thresholdMs: 50,
    open: async () => ({ sample, close }),
  };
  return { entry, close };
}

function run(workflows: Workflow[], closeRun = vi.fn(async () => {})) {
  return runBenchmark({
    workflows,
    counts: { runs: 3, warmups: 2, samples: 3 },
    startRun: async () => ({
      context: async () => context,
      close: closeRun,
    }),
    describeFailure: (error) => (error as Error).message,
    log: () => {},
  });
}

describe('runBenchmark', () => {
  it('leaves the warm-ups out of the statistics of every run', async () => {
    let calls = 0;
    // Each run takes 5 samples: the first 2 are slow warm-ups.
    const { entry, close } = workflow('W1', async () =>
      calls++ % 5 < 2 ? 1000 : 10,
    );

    const [result] = await run([entry]);

    expect(result).toMatchObject({
      status: 'measured',
      verdict: 'within threshold',
      medianRangeMs: { min: 10, max: 10 },
      p95RangeMs: { min: 10, max: 10 },
    });
    expect(calls).toBe(15);
    expect(close).toHaveBeenCalledTimes(3);
  });

  it('keeps the first-resend time of each measured sample next to it', async () => {
    let calls = 0;
    const { entry } = workflow('W10', async () => {
      const call = calls++ % 5;
      return { elapsedMs: 100 + call, firstResendMs: 10 + call };
    });

    const [result] = await run([entry]);

    expect(result).toMatchObject({
      status: 'measured',
      medianRangeMs: { min: 103, max: 103 },
    });
    expect(result).toHaveProperty('runs.0.samplesMs', [102, 103, 104]);
    expect(result).toHaveProperty('runs.0.firstResendMs', [12, 13, 14]);
  });

  it('records no statistics for a workflow that fails in a later run', async () => {
    let calls = 0;
    const failing = workflow('W4', async () => {
      if (++calls > 7) throw new Error('Expected status 201, got 500.');
      return 1;
    });
    const healthy = workflow('W5', async () => 1);
    const closeRun = vi.fn(async () => {});

    const results = await run([failing.entry, healthy.entry], closeRun);

    expect(results[0]).toEqual({
      id: 'W4',
      title: 'W4',
      thresholdMs: 50,
      status: 'failed',
      failure: 'Expected status 201, got 500.',
    });
    expect(results[1]).toMatchObject({ status: 'measured' });
    // Failed in run 2, so not attempted in run 3; the session is still closed.
    expect(calls).toBe(8);
    expect(failing.close).toHaveBeenCalledTimes(2);
    expect(closeRun).toHaveBeenCalledTimes(3);
  });

  it('fails a workflow whose sample has no valid duration', async () => {
    const [result] = await run([workflow('W8', async () => Number.NaN).entry]);

    expect(result).toMatchObject({
      status: 'failed',
      failure: 'The sample returned no valid duration.',
    });
  });
});
