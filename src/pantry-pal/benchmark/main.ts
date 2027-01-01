import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { browserWorkflows } from './browser-workflows.js';
import { removeDirectory } from './files.js';
import { readEnvironment, redact, writeResults } from './report.js';
import { startRunSession } from './run-session.js';
import { runBenchmark } from './runner.js';
import { serverWorkflows } from './server-workflows.js';
import { PROTOCOL } from './stats.js';

const APPROVED_IDS = Array.from({ length: 10 }, (_, index) => `W${index + 1}`);
/** This file runs from `src/pantry-pal/benchmark/dist/benchmark/`. */
const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../..',
);

function positiveInteger(value: string, name: string, minimum = 1): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < minimum) {
    throw new Error(`--${name} must be an integer of at least ${minimum}.`);
  }
  return number;
}

function readOptions() {
  const { values } = parseArgs({
    options: {
      runs: { type: 'string', default: String(PROTOCOL.runs) },
      warmups: { type: 'string', default: String(PROTOCOL.warmups) },
      samples: { type: 'string', default: String(PROTOCOL.samples) },
      workflows: { type: 'string' },
      out: { type: 'string' },
    },
  });
  const all = [...serverWorkflows, ...browserWorkflows].sort(
    (a, b) => APPROVED_IDS.indexOf(a.id) - APPROVED_IDS.indexOf(b.id),
  );
  const wanted = values.workflows?.split(',');
  const unknown = wanted?.filter((id) => !all.some((w) => w.id === id));
  if (unknown?.length) {
    throw new Error(`Unknown workflows: ${unknown.join(', ')}.`);
  }
  return {
    counts: {
      runs: positiveInteger(values.runs, 'runs'),
      warmups: positiveInteger(values.warmups, 'warmups', 0),
      samples: positiveInteger(values.samples, 'samples'),
    },
    workflows: wanted ? all.filter((w) => wanted.includes(w.id)) : all,
    out: values.out && path.resolve(values.out),
  };
}

async function main(): Promise<void> {
  const { counts, workflows, out } = readOptions();
  const apiDir = path.join(REPO_ROOT, 'src', 'pantry-pal');
  const staticDir = path.join(REPO_ROOT, 'src', 'pantry-pal.Frontend', 'dist');
  for (const built of [
    path.join(apiDir, 'dist', 'index.js'),
    path.join(staticDir, 'index.html'),
  ]) {
    if (!fs.existsSync(built)) {
      throw new Error('The app is not built. Run "npm run build" first.');
    }
  }
  const environment = readEnvironment(REPO_ROOT);
  const file =
    out ??
    path.join(
      REPO_ROOT,
      'test-results',
      'benchmark',
      `${environment.dateUtc.replaceAll(':', '-')}.json`,
    );

  const abort = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => abort.abort());
  }
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pantry-pal-bench-'));
  try {
    const results = await runBenchmark({
      workflows,
      counts,
      startRun: (run) =>
        startRunSession({
          runDir: path.join(tempRoot, `run-${run}`),
          apiDir,
          staticDir,
          signal: abort.signal,
          recordEnvironment: (name, value) => {
            environment[name] = value;
          },
        }),
      describeFailure: (error) =>
        redact(error instanceof Error ? error.message : String(error), [
          [tempRoot, '<tmp>'],
          [REPO_ROOT, '<repo>'],
          [os.homedir(), '<home>'],
        ]),
      log: (message) => console.log(message),
    });
    abort.signal.throwIfAborted();
    writeResults(file, {
      environment,
      counts,
      workflows: results,
      notMeasured: APPROVED_IDS.filter(
        (id) => !results.some((r) => r.id === id && r.status === 'measured'),
      ),
    });
    console.log(`Results: ${path.relative(REPO_ROOT, file)}`);
    const failed = results.filter((result) => result.status === 'failed');
    if (failed.length > 0) {
      console.error(`Failed workflows: ${failed.map((r) => r.id).join(', ')}`);
      process.exitCode = 1;
    }
  } finally {
    removeDirectory(tempRoot);
  }
}

await main();
