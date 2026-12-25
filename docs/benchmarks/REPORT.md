# Benchmark

Local measurements on one machine, written by `npm run benchmark`. They do not predict performance on other hardware, over a network, or under concurrent load. Raw data: [results.json](results.json).

| Records per source | Read per run | Runs | Median | P95 | Min | Max | Errors |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 10,000 | 20,000 | 20 | 73.5 ms | 93 ms | 69 ms | 94 ms | 0 |
| 50,000 | 100,000 | 20 | 367.5 ms | 388 ms | 347 ms | 390 ms | 0 |
| 100,000 | 200,000 | 20 | 752 ms | 764 ms | 735 ms | 767 ms | 0 |

Where the time goes (median / P95, ms), and memory:

| Records per source | PostgreSQL read | MongoDB read | Validation | Worker peak memory |
|---:|---:|---:|---:|---:|
| 10,000 | 44 / 47 | 61 / 82 | 7.6 / 10.6 | 300.8 MiB |
| 50,000 | 156.5 / 163 | 319.5 / 335 | 41.7 / 49.6 | 411.4 MiB |
| 100,000 | 315.5 / 341 | 633 / 644 | 112.7 / 138.4 | 540.2 MiB |

## Row cap
- **100,000 per source:** every row was compared in all 22 runs.
- **100,001 per source:** reported as INCONCLUSIVE, with no comparison and no incident, in all 3 runs.

## Method
- Production image, one worker, in a separate Compose project with fresh volumes, removed afterwards. Each size has its own dataset and batch, and a newly started worker.
- 2 warm-up runs per size are left out of the timings but count towards errors and peak memory.
- **Execution** runs from claim to committed results, from the worker's log timestamps. Time spent queued is excluded.
- **Read** covers fetching and converting one batch. Both sources are read at the same time in one process, so the two figures overlap and must not be added.
- **Validation** is the sum of the check durations stored with the results.
- **Peak memory** is the worker process's highest resident size (VmHWM). Databases are not included.
- **P95** is the nearest-rank value of 20 runs.
- An error is any run that failed, retried or gave a wrong result. Every thousandth amount differs, so each run has a known answer.

## Environment
- Apple M5, 10 cores, 24 GiB; Darwin 25.5.0 arm64
- Docker 29.6.1 with 10 CPUs and 7.8 GiB; no container limits
- Node v22.24.0, PostgreSQL 16.16 (shared_buffers 128MB), MongoDB 7.0.50 (cache 0.5 GB)
- 6 other containers were running; load average at the start was 2.9
- Commit `48cf4c6abd675c3afdcec0470e22c8e20f649367`, 2026-12-25T16:52:40.905Z
