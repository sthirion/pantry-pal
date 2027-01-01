# Story 57: Performance baseline

## Result

**No optimization made.** No workflow is over its threshold in all 3 runs, so none is a bottleneck. Production runtime code is unchanged and the app version is not bumped. W7 and W10 are unstable: each is over its threshold in some runs only.

The thresholds are planning thresholds for this machine and dataset. They are not production guarantees and not a pass/fail gate.

## Verdicts

p95 in milliseconds.

| Workflow | Run 1 p95    | Run 2 p95    | Run 3 p95 | Threshold | Verdict          |
| -------- | ------------ | ------------ | --------- | --------- | ---------------- |
| W1       | 4.6          | 9.7          | 4.4       | 200       | Within threshold |
| W2       | 920.6        | 967.0        | 643.4     | 1,000     | Within threshold |
| W3       | 227.2        | 392.0        | 176.2     | 1,000     | Within threshold |
| W4       | 22.2         | 20.4         | 8.4       | 50        | Within threshold |
| W5       | 3.6          | 3.4          | 1.3       | 100       | Within threshold |
| W6       | 41.7         | 38.1         | 32.6      | 100       | Within threshold |
| W7       | 189.7        | **230.7**    | 158.8     | 200       | Unstable         |
| W8       | 1.8          | 3.2          | 2.3       | 50        | Within threshold |
| W9       | 1,189.7      | 877.6        | 898.8     | 3,000     | Within threshold |
| W10      | **13,079.1** | **12,469.5** | 8,880.7   | 10,000    | Unstable         |

W2 came within 33 ms of its threshold in run 2.

## Medians and ranges

All values in milliseconds. A range is the lowest and highest of the 3 run values.

| Workflow | Run 1 median | Run 2 median | Run 3 median | Median range        | p95 range           |
| -------- | ------------ | ------------ | ------------ | ------------------- | ------------------- |
| W1       | 4.1          | 4.4          | 3.8          | 3.8 to 4.4          | 4.4 to 9.7          |
| W2       | 783.1        | 713.7        | 615.3        | 615.3 to 783.1      | 643.4 to 967.0      |
| W3       | 189.4        | 292.5        | 157.4        | 157.4 to 292.5      | 176.2 to 392.0      |
| W4       | 18.5         | 15.7         | 7.8          | 7.8 to 18.5         | 8.4 to 22.2         |
| W5       | 1.6          | 2.1          | 1.1          | 1.1 to 2.1          | 1.3 to 3.6          |
| W6       | 28.4         | 27.1         | 23.2         | 23.2 to 28.4        | 32.6 to 41.7        |
| W7       | 156.8        | 155.4        | 128.6        | 128.6 to 156.8      | 158.8 to 230.7      |
| W8       | 1.4          | 2.5          | 1.6          | 1.4 to 2.5          | 1.8 to 3.2          |
| W9       | 1,067.2      | 858.4        | 830.9        | 830.9 to 1,067.2    | 877.6 to 1,189.7    |
| W10      | 11,797.3     | 11,677.3     | 8,661.1      | 8,661.1 to 11,797.3 | 8,880.7 to 13,079.1 |

Run 3 had the lowest median on nine workflows (all but W8) and the lowest p95 on eight (all but W8 and W9). The results do not show why: machine load, power state and temperature were not recorded. The spread between runs is large enough that a later before and after comparison should expect it.

## W10: retry wait and sync

The app does not end a running retry wait when the network returns. The benchmark goes online 11 s after the first failed send, and the next retry is due at 15 s, so every sample waits about 4 s before anything is sent. `firstResendMs` measures that wait. The sync column is each sample's total minus its own `firstResendMs`.

| Run | Retry wait median | Retry wait p95 | Sync median | Sync p95 | Samples with sync over 6 s |
| --- | ----------------- | -------------- | ----------- | -------- | -------------------------- |
| 1   | 4,035             | 4,073          | 7,762       | 9,048    | 30 of 30                   |
| 2   | 4,032             | 4,080          | 7,622       | 8,422    | 21 of 30                   |
| 3   | 4,018             | 4,042          | 4,637       | 4,866    | 0 of 30                    |

What the data shows about run 3 being about 3 s faster:

- The retry wait does not explain it. It stayed between 4.00 and 4.10 s in all 90 samples.
- The difference is entirely after the first resend. The sync took about 7.7 s in runs 1 and 2 and about 4.6 s in run 3.
- The change happened during run 2, not between runs. Its last seven samples synced in 4.3 to 4.9 s, the same span as run 3.
- The data cannot tell why the sync got faster. Nothing inside the sync was timed.

The verdict depends on the fixed 11 s offset. The sync p95 without the wait is under 10,000 ms in all 3 runs, while the wait of about 4 s puts runs 1 and 2 over. This is arithmetic on the measured samples, not a measurement without the wait. Going online at another point of the retry schedule would give another wait and could give another verdict.

## Measured tree

- Commit: `084f004974192bec104b1e25700e8c611be6f5f4`, with no uncommitted changes. The pull request is squash-merged, so this commit is reachable through the pull request head ref.
- The tree includes stories 55 and 56. It differs from `main` only by the benchmark harness and its `package.json` scripts, so the production runtime code is that of `main`.

## Environment

| Item       | Value                                           |
| ---------- | ----------------------------------------------- |
| CPU        | Intel Core Ultra 9 275HX, 24 logical processors |
| RAM        | 31 GiB                                          |
| OS         | Windows_NT 10.0.26300 x64                       |
| Node       | v26.2.0                                         |
| Chromium   | 159.0.8154.6, headless                          |
| Date (UTC) | 2027-01-01T18:54:45Z                            |

## Dataset

Seed version 1, the "typical household", seeded twice: household A is measured and household B is the isolation control. Each household has:

- 10 live lists with 500 live items
- 100 items in the largest list: 70 active (7 of them favourites) and 30 crossed off
- 400 items across the other 9 lists
- 500 soft-deleted item rows
- 300 saved suggestion names
- 50 changed items for the incremental sync
- 25 queued offline changes: 13 adds and 12 cross-offs

## Workloads

| ID  | Operation, start to end                                                                     |
| --- | ------------------------------------------------------------------------------------------- |
| W1  | Server: `GET /api/sync?since=0`, request to full body received                              |
| W2  | Browser: open the lists overview with local data, until all 10 lists and their counts show  |
| W3  | Browser: tap the largest list, until all 100 item rows are rendered                         |
| W4  | Server: `PUT` a new item into the largest list                                              |
| W5  | Server: `GET /api/suggestions`                                                              |
| W6  | Browser: type `s` in the empty add-item field on the largest list, until 8 suggestions show |
| W7  | Browser: submit `Benchmark item` on the largest list, until its row shows                   |
| W8  | Server: `GET /api/sync?since=<cursor>` returning the 50 changed items                       |
| W9  | Browser: signed in with an empty local store, until the lists and counts show               |
| W10 | Browser: reconnect with 25 queued changes, until the outbox is empty                        |

## Method

- `npm run benchmark`, which builds the app first. See the [benchmark README](../../src/pantry-pal/benchmark/README.md).
- 3 runs, each with a fresh database, process and browser profile, and 5 warm-ups and 30 measured samples per workflow. The result file reports that it conforms to the protocol and that no workflow is unmeasured.
- Median: mean of the two middle samples. p95: nearest rank (29th of 30).
- Timeouts: 10 s for a server request, 60 s for a browser sample.
- Server workflows: built API, SQLite file, loopback HTTP, one `GET /api/me` before the timed request.
- Writing workflows restore the database with the server stopped, so each sample measures a newly started process.
- Browser workflows: built frontend, Pixel 7 emulation, 4x CPU throttle on the timed part, timed in the page up to the first painted frame after the end condition.
- W10 enters its queue offline without CPU throttle and polls the outbox every 50 ms. A sample counts only when the server holds every queued change.

The figures come from `test-results/benchmark/2027-01-01T18-54-45.030Z.json`, which is a local artifact and not committed.

## Limitations

- Node 26.2.0 was used. The project specifies Node 22.
- The server ran without `NODE_ENV=production`.
- One Windows machine over loopback, not the production VPS, a real network or a real phone. The CPU throttle only approximates a phone.
- Run-to-run variation is large (see above), and its cause was not investigated.
- An earlier baseline attempt was killed during run 3. The cause is unknown. It produced no result file and was discarded, and none of its figures are used here.
- No profiling was done.

## What to profile next

No workflow is a bottleneck, so no profiling is required for this story. If W7 or W10 is over its threshold in all 3 runs of a later baseline, start here:

- W7: a Chromium performance profile of the time from Enter to the painted row under the 4x throttle, comparing slow and fast samples.
- W10: timed spans for each queued request (server handling and the client time between requests) and for the work after the last send, comparing samples that sync in about 7.7 s and in about 4.6 s. The retry wait is a separate matter: reconnecting does not wake the backoff, which can wait up to 60 s.
