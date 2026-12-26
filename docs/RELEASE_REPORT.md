# Release report: 1.0.0-rc.1

Results observed on one Apple M5 laptop on 2026-12-26. This is evidence from local testing, not a statement of production readiness.

## Verification
`npm run verify` at commit `507d7e4`, clean tree, in GitHub Actions mode on the laptop: every gate exited 0.

| Gate | Result |
|---|---|
| Build, type check, lint with zero warnings, API document matches the code | passed |
| Production dependency audit | 0 known vulnerabilities |
| Unit tests | 168 passed |
| Integration tests on real PostgreSQL and MongoDB | 102 passed |
| Browser tests on the Compose stack | 14 passed |
| Other stack checks: image contents, ports, crash recovery, source outage, persistence, logs | 14 passed |

No test failed or was skipped. `npm run rehearse:https` also passed. Later commits change documentation only; `npm run check:release` confirms that the evidence belongs to the commit being released.

## Requirements
| Id | Status | Evidence |
|---|---|---|
| DG-01 PostgreSQL and MongoDB connectors | Verified | `connectors.test.ts`, including refused writes |
| DG-02 Catalog, schema and health | Verified | Drift and sampling tests. MongoDB schema is labelled as inferred |
| DG-03 Fixtures | Verified | Database counts asserted; a second seed writes nothing |
| DG-04 Eight checks | Verified | `rules.test.ts`, `golden.test.ts`, `row-cap.test.ts` |
| DG-05 Durable jobs | Verified | `worker.test.ts`, `isolation.test.ts`, `crash.test.ts` with killed and frozen processes |
| DG-06 Incidents and audit | Verified | `api.test.ts`, browser tests |
| DG-07 Interface on the real API | Verified | Browser tests, also at phone width |
| DG-08 Authentication, roles, limits | Verified | Negative cases in `api.test.ts`; viewer redaction also through HTTPS |
| DG-09 Investigations | Verified with rules. AI: **mocked HTTP only** | `ai.test.ts` in both suites: 18 ways an answer can be unusable, timeouts, limits, approval, single execution |
| DG-10 Setup, tests, CI, deployment | Verified locally | HTTPS rehearsal, backup and restore. The only GitHub run so far, at `00a221d`, failed; the fix has not run there yet |

## Demo batches
| | `demo-healthy` | `demo-affected` |
|---|---:|---:|
| Reference / downstream rows | 10,000 / 10,000 | 10,000 / 9,975 |
| Missing / unexpected keys | 0 / 0 | 30 / 0 |
| Duplicated keys / excess rows | 0 / 0 | 5 / 5 |
| Comparable / matching amounts | 10,000 / 10,000 | 9,965 / 9,953 |
| Outcome / incidents | Pass / 0 | Fail / 4 |

## Performance
Measured at `507d7e4` by `npm run benchmark`. One worker, 2 warm-up and 20 measured runs per size, local containers.

| Records per source | Median | P95 | Peak worker memory | Errors |
|---:|---:|---:|---:|---:|
| 10,000 | 72 ms | 97 ms | 313 MiB | 0 |
| 50,000 | 367 ms | 388 ms | 396 MiB | 0 |
| 100,000 | 770 ms | 798 ms | 550 MiB | 0 |

At 100,001 records all 3 runs were INCONCLUSIVE, as intended. The first run after a worker starts is slower and is not measured. API latency, concurrent load and network distance were not measured. [Full report](benchmarks/REPORT.md).

## Tested by hand
Backup and restore into a new project, changing an account password, and starting the previous release on the migrated database, all with the commands in the [runbook](RUNBOOK.md).

## Not verified
| Item | What it needs |
|---|---|
| Live AI provider | An OpenAI API key, a chosen model and approval to spend. Until then this is not an "AI-powered" product |
| Oracle | A reachable, authorized server, and a connector. None is implemented; the interface says "Not configured" |
| Public HTTPS, certificates and access from outside | An approved host and DNS name |
| CI on GitHub | A new workflow run. The run at `00a221d` failed 2 of 102 integration tests; the likely cause was reproduced and fixed locally (D-29) |

## Known limitations
- The two sources are not read from one snapshot, so results are exact only for batches that no longer change.
- The checks on an AI explanation cannot detect a false sentence that uses supplied figures.
- Login limits are kept in memory and reset on restart.
- Repeated failures are not merged into one incident.
- No memory limits are set on containers, and old runs are not deleted automatically.
- 10 moderate advisories remain in Jest, a development-only tool (D-16).

## Résumé wording supported by this evidence
- Built a data reliability platform for PostgreSQL and MongoDB with eight deterministic checks, durable background jobs, role-based access and an auditable incident workflow.
- Compared 100,000 records per source in a median of 0.77 s on a laptop. Tests confirm the exact discrepancies: 30 missing, 5 duplicated and 12 mismatched orders in a synthetic 10,000-order batch.
- Verified with 284 automated tests, including workers killed in the middle of a run.

Do not claim customers, production use, a public deployment or a verified AI integration.
