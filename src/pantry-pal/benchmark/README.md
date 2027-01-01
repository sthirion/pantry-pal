# Performance benchmark

Measures the typical household workflows against the built app. It is run by hand only: no test suite and no CI job starts it.

## Run it

From the repository root, after `npm ci` and, once, `npx playwright install chromium`:

```powershell
npm run benchmark
```

One command does everything unattended: it builds the app (so the result never describes a stale `dist`), seeds households A and B into a temporary database, runs 3 independent runs of 5 warm-ups and 30 samples per workflow, writes `test-results/benchmark/<UTC time>.json`, removes its temporary data and exits 0. It exits non-zero and names the workflow when one fails; that workflow gets no statistics.

Commit your changes first, so the recorded commit SHA describes what was measured (`uncommittedChanges` says otherwise). Close other heavy programs.

For a quick check of the harness itself (the results are marked `conformsToProtocol: false`):

```powershell
npm run benchmark -- --runs 1 --warmups 1 --samples 3
```

Other options: `--workflows W1,W4` and `--out <file>`.

## Browser workflows

A browser sample fails on any `/api/` answer of 400 or more, including one that arrives after the timed part.

W2, W3, W6, W7, W9 and W10 run the built frontend, served by the built API, in headless Chromium with Pixel 7 emulation and a 4x CPU throttle on the timed part. The page takes the time itself, up to the first painted frame after the end condition. Every sample launches a browser on a restored copy of a signed-in profile (W9: without local data); W7, W9 and W10 also get the database back.

W10 enters the same queue in every sample (13 adds, then 12 cross-offs) while offline and goes online 11 s after the first failed send. The app does not end a running retry wait when the network returns, so the time includes the rest of the wait until the retry at 15 s; each run records the time from online to that first resend as `firstResendMs`. A sample counts only when the server then holds every queued change.

## Safety

The server is started with an explicit environment, so a `DB_PATH` set in your shell is not used. The database is a temporary file, every connection goes to `127.0.0.1`, and the users and credentials are synthetic and random per run.

## Layout

| File                                          | Purpose                                                  |
| --------------------------------------------- | -------------------------------------------------------- |
| `dataset.ts`, `seed.ts`                       | The deterministic two-household dataset                  |
| `server.ts`, `files.ts`                       | The built API as a child process; snapshots              |
| `run-session.ts`                              | One run: fresh database, port, sign-in, snapshot         |
| `runner.ts`, `stats.ts`                       | Sampling, failure handling, statistics and verdict rules |
| `server-workflows.ts`, `browser-workflows.ts` | The workflows                                            |
| `browser.ts`, `page-scripts.ts`               | Profiles, emulation and the timing inside the page       |
| `queue-check.ts`                              | W10: the server holds every queued change                |
| `report.ts`                                   | Environment and result file                              |
