# Benchmark

Local measurements on one machine, written by `npm run benchmark`. They do not predict performance on other hardware, over a network, or under concurrent load. Raw data: [results.json](results.json).

| Records per source | Read per run | Runs | Median | P95 | Min | Max | Errors |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 10,000 | 20,000 | 20 | 75 ms | 99 ms | 70 ms | 101 ms | 0 |
| 50,000 | 100,000 | 20 | 379.5 ms | 403 ms | 356 ms | 409 ms | 0 |
| 100,000 | 200,000 | 20 | 784.5 ms | 809 ms | 743 ms | 818 ms | 0 |

Where the time goes (median / P95, ms), and memory:

| Records per source | PostgreSQL read | MongoDB read | PostgreSQL ping | MongoDB ping | Rule evaluation | Worker peak memory |
|---:|---:|---:|---:|---:|---:|---:|
| 10,000 | 45 / 50 | 63 / 86 | 0.7 / 1 | 0.4 / 0.8 | 7 / 8.5 | 324.4 MiB |
| 50,000 | 157.5 / 184 | 321.5 / 344 | 0.5 / 1.1 | 0.5 / 0.8 | 48.3 / 53.8 | 402.6 MiB |
| 100,000 | 320.5 / 349 | 657 / 677 | 0.4 / 1 | 0.6 / 0.7 | 119 / 130.7 | 526.1 MiB |

## Row cap
- **100,000 per source:** every row was compared in all 22 runs.
- **100,001 per source:** reported as INCONCLUSIVE, with no comparison and no incident, in all 3 runs.

## Method
- Production image, one worker, in a separate Compose project with fresh volumes, removed afterwards. Each size has its own dataset and batch, and a newly started worker.
- 2 warm-up runs per size are left out of the timings but count towards errors and peak memory.
- **Execution** runs from claim to committed results, from the worker's log timestamps. Time spent queued is excluded.
- **Read** covers fetching and converting one batch. Both sources are read at the same time in one process, so the two figures overlap and must not be added.
- **Ping** is the round trip of the connectivity probe before each read, stored to 0.1 ms.
- **Rule evaluation** is the sum of the 13 check durations stored with the results, measured on the monotonic clock. It contains no source access. Reports before 2026-12-26 added the ping latencies to this figure, so the two are not comparable.
- The remainder of the execution time is schema discovery, waiting between steps and writing the results; it is not measured separately.
- **Peak memory** is the worker process's highest resident size (VmHWM). Databases are not included.
- **P95** is the nearest-rank value of 20 runs.
- An error is any run that failed, retried or gave a wrong result. Every thousandth amount differs, so each run has a known answer.

## Environment
- Apple M5, 10 cores, 24 GiB; Darwin 25.5.0 arm64
- Docker 29.6.1 with 10 CPUs and 7.8 GiB; no container limits
- Node v22.24.0, PostgreSQL 16.16 (shared_buffers 128MB), MongoDB 7.0.50 (cache 0.5 GB)
- 13 other containers were running; load average at the start was 4.1
- Commit `fc9e21ee49dfecf768d375709832521ee7c13bf0`, 2026-12-25T23:17:21.006Z
