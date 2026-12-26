# Decisions

Interpretations and additions made while implementing the v1.0 specification. None removes a requirement or changes the architecture. Items marked **review** add something the specification does not name; **approved** means the independent review accepted it.

## D-01 Dependency versions
Pinned to exact versions in `package-lock.json`.
- **NestJS 11**, not 12: version 12 ships as ESM only, and the Jest and decorator toolchain here is CommonJS.
- **TypeScript 5.9**, not 7: `ts-jest` and `typescript-eslint` do not support 7.
- **MongoDB driver 7.10**: the 6.x line has an unpatched critical advisory (GHSA-qmhq-mh7j-xr7c), and 8.0 needs a newer Node 22 than the base image guarantees.
- Jest runs with `--experimental-vm-modules` because the MongoDB driver loads `os` through a dynamic import. Production code does not need the flag.

## D-02 Additional columns and one table (**approved**)
The minimum logical schema is kept in full. Added:
- `runs.as_of`, `runs.config_snapshot`: freeze the clock and configuration a run was created with.
- `runs.request_fingerprint`: detects an idempotency key reused for a different request.
- `runs.metrics`: rows read and read time per source.
- `check_results.summary`, `check_definitions.description`: readable text.
- `investigations.execution_token`, `execution_lease_until`: fence concurrent executions.
- `worker_heartbeats` table: worker status for the dashboard and container health check.

## D-03 Eight checks, thirteen results
Connectivity, schema, freshness, field validity and duplicates are evaluated per source; row count, key coverage and amounts once per run. That is 5 x 2 + 3 = 13 rows, unique on `(run_id, code, scope)`.

## D-04 One root cause, one ERROR
An unreachable source is an ERROR on CONNECTIVITY only. A reachable source whose batch cannot be read is an ERROR on FIELD_VALIDITY, the first check that needs rows. Everything that depends on the failure is INCONCLUSIVE with a reason, so one outage does not open a dozen incidents.

## D-05 Freshness edge cases
No valid timestamp: INCONCLUSIVE. Newest valid timestamp stale, or more than five minutes after `as_of`: FAIL. Newest is fresh but some rows have invalid timestamps: INCONCLUSIVE, because the true newest value is unknown.

## D-06 No numeric coercion
A BSON double is not accepted as an integer amount even when it has no fractional part, and numeric text is not parsed. Both are reported as `INVALID_TYPE`.

## D-07 Schedules
Missed slots are skipped: one run is created for the due slot and `next_due_at` moves to the next future slot on the same grid. Enabling a schedule places the first run one full interval ahead.

## D-08 AI mode (superseded by D-23)
Only `AI_MODE=off` is implemented in this wave. `openai` and `anthropic` stop startup with a clear message. Proposals are rule-based, labelled `DETERMINISTIC`, and pass the same strict plan policy an untrusted proposal would. That policy also refuses reasons that look like queries, accepting that some innocent wording is refused.

## D-09 What viewers can see (**approved**)
Because a viewer may be an anonymous demo visitor, audit actors, trace ids, incident staff emails and resolution notes are withheld from that role.

## D-10 Demo button
The login page must know whether demo mode is on before anyone signs in. The API writes a boolean into a `<meta>` tag of `index.html`, which avoids adding a public endpoint to the API contract.

## D-11 Login rate limit
Counters live in API process memory: per address and account, and per address. This is correct for the single API replica in this release and resets on restart. More replicas would need shared storage.

## D-12 What a schema result claims (**approved**)
SCHEMA_CONTRACT separates metadata from the rows of the batch, and reports `batchCoverage` (`FULL`, `PARTIAL`, `EMPTY`, `NONE`) and `batchRowsChecked`.
- A violation seen in metadata that governs the batch, or in any row that was read, is a FAIL even when coverage is incomplete.
- PASS and WARN need every row of the batch. Otherwise the result is INCONCLUSIVE and says that only metadata, or part of the batch, was checked.
- Unreadable metadata is an ERROR unless the rows already show a violation.

An unreadable or oversize batch therefore changes this check from PASS to INCONCLUSIVE.

## D-13 Batch-scoped schema for inferred sources (**approved**)
A MongoDB collection sample mixes batches, so it no longer decides a batch's result. A second sample, limited to the batch and to 200 documents, does. The collection sample still feeds the source page, and its drift is reported as `collectionDriftDetected` without changing the status. A declared PostgreSQL catalog governs every batch, so it needs no second sample.

Migration 0002 adds nullable `schema_snapshots.batch_id` so that batch drift is compared with the same batch. Existing rows keep NULL, meaning the whole source.

## D-14 Failing schedules
Each due schedule is processed in its own transaction. If no run can be created, the slot is skipped, a `SCHEDULE_FAILED` audit event is written, and the schedule stays enabled for its next slot: one failure per interval. If even that cannot be recorded, the worker sets the schedule aside for 60 seconds. `POST /runs` reports invalid stored configuration as 409 `CONFIGURATION_INVALID`.

## D-15 Cancelling source reads
The run budget, a lost lease and shutdown all abort one signal that reaches the drivers. PostgreSQL statements are stopped with `pg_cancel_backend`, which a role may use on its own sessions, and the connection is discarded. MongoDB uses the driver's `signal` option, which closes the connection; `maxTimeMS` bounds the operation on the server. Cleanup may take up to 2 seconds, so the lease must exceed the budget by more than that. An approved diagnostic has the same budget and returns 504 `DIAGNOSTIC_TIMEOUT`, leaving the approval usable.

## D-16 Development-only advisories left open
`npm audit` reports 10 moderate findings, all caused by two packages inside Jest: `glob` 10.5.0 ([GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4)) and `minimatch` 9.0.9 ([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4)). Checked on 2026-12-25:
- Jest 30.5.2, the latest release, was installed and reverted. It moves to `glob` 13, which has another open advisory, and raised the count from 10 to 18.
- No patched release exists in the ranges Jest accepts. Forcing `glob` 14 and `minimatch` 11 through `overrides` would run Jest on major versions it does not declare support for.
- Exposure is small: the affected code matches file patterns, and here those come only from this repository's own Jest configuration.

Revisit when Jest updates `glob`. `npm audit --omit=dev` reports nothing.

## D-17 No package manager in the runtime image
The Node base image bundles npm, which carries the same affected `glob` and `minimatch`. The application never runs npm, so the final image deletes npm, npx, corepack and yarn. They still exist in the base image's lower layers, but not in the container's filesystem. `verify:stack` fails if the image contains a development-only package or any `node_modules` outside `/app`.

## D-18 Deadline on the monotonic clock
D-15 relied on a timer alone, so a result computed by code that blocked the event loop could be accepted after the budget. `withBudget` now fixes a deadline with `performance.now()` before the work starts and checks it before accepting a value. An earlier cancellation keeps its own reason, and work that throws synchronously also aborts the signal.

Limit: a timer cannot interrupt synchronous CPU-bound code. Such work runs to its end and is refused only then. The row cap bounds how long rule evaluation can take, so worker threads were not added.

## D-19 Check durations exclude source latency
`durationMs` of CONNECTIVITY used to include the probe's round trip, which also inflated the benchmark's validation figure. Every `durationMs` now covers rule evaluation only. The round trip remains available as the `latencyMs` metric. Results stored before this change keep their old values.

## D-20 Figures derived in the interface
Coverage, agreement, row balance and affected orders are computed from stored check results by the pure functions in `apps/web/src/lib`. They return nothing when a check was inconclusive, a denominator is zero or evidence is incomplete.
- The row balance is drawn as steps only when the steps add up to the observed downstream total.
- Affected orders are a union of ids, never a sum of counts, and are given only when every id is present in the evidence. Otherwise the number of checks needing review is stated.
- Evidence always states the total found and how many records are listed. DataGuard keeps at most 50 per check, and the filter covers only those.

## D-21 Pass counts on runs
Run lists show "9 / 13" checks passed. `RunDto` gained `checksPassed` and `checksTotal`, counted in SQL from the stored results, because fetching every listed run in full would be an unbounded set of requests. Both are 0 until results are published. Any signed-in role can already read the same results through `/runs/:id`, so nothing new is exposed.

## D-22 Where the interface departs from the approved design
The layout, colours, type, banner, illustration and chart follow the approved design. These differences are deliberate:
- The headline depends on the newest run alone. Queued, running, failed, inconclusive and unavailable states have their own wording, and figures from an earlier run are labelled as such.
- "Active incidents" replaces "Open incidents" in the figures, because the count includes acknowledged ones. "Reference" replaces "expected" in the row equation, because the batch's expected count is a separate value.
- A run page opens on "All findings" instead of the first one, so no failed check is hidden behind a tab. Missing order IDs form a compact grid; the design's "Present" and "Missing" columns had the same value in every row.
- The navigation adds Settings for admins and a sign-out button. The footer names the signed-in account and the worker's state.
- Latest results per batch and freshness, which the specification requires on the overview, sit below the recent runs in closed sections.

Inter is served from the application's own origin with its licence at `/licenses/inter-OFL.txt`, so the content security policy is unchanged. The file is a subset for Latin text; other characters fall back to the system font.

## D-23 AI provider
OpenAI is the one provider, as the release instructions name it when none has been chosen. `AI_MODE=anthropic` stops startup with a clear message.
- The API is called with `fetch` rather than an SDK: it is one request, and an SDK would add a dependency and its own automatic retries.
- The model must be configured; there is no default, because none has been verified. Startup fails without a model or key.
- The provider's address is a constant. An environment value could otherwise send the key and evidence elsewhere.
- Failed calls are not retried and count towards the limits, because they may have been billed.

## D-24 What the model receives
Counts, statuses, configured field names and issue counts of the incident's own run. All 13 results are included so that the choice between diagnostics can be reasoned; evidence may be cited from any of them, but must include the incident's own. Sample ids, amounts, summaries, batch names and source names are left out. The optional `question` is accepted, as the API contract requires, but not forwarded: it is free text that could hold personal data or instructions.

## D-25 Checks on the model's wording
Beyond the plan policy, an explanation is refused if it contains a number that was not supplied, a record id, a percentage, a confidence claim, a link or markup. This refuses some harmless sentences and cannot detect a false sentence that uses supplied figures. The rule-based proposal remains available in either case.

## D-26 Recording how a proposal came about
Migration 0003 adds nullable `investigations.ai_outcome` and `ai_code`, and an index for counting model calls. Without them, the reason for a fallback would disappear when the page is reloaded. Existing rows keep NULL and are shown as before. Daily limits are counted from the audit log, so they survive restarts.

## D-27 Findings worded from fields
Incident titles in the interface come from the check's recorded counts, not from the stored sentence. New summaries use proper singular and plural forms. Stored titles, results and audit entries are not rewritten; older "row(s)" wording is adjusted only when displayed. `IncidentDto`, `freshness` and `latestByBatch` gained dataset and batch ids, so that figures from two datasets cannot be mixed.

## D-28 Deployment
The supplied overlays were kept and tightened: the proxy has a read-only filesystem, one capability and no admin endpoint, and container logs are rotated. The rehearsal gained checks for setup credentials, security headers, the investigation flow and viewer redaction, and recreates every container instead of restarting two. No memory limits are set, because none have been tested at the row cap. CI uploads only `reports/verify.json`; logs and browser traces can contain session data.

## D-29 CI on small runners
The first GitHub run failed 2 of 102 integration tests, and its log did not name them. With the test databases and suites limited to a fraction of two CPUs, the same number failed locally: two tests in `isolation.test.ts` whose 500 ms run budget could expire before the read under test had started, or during the retry. They now start the budget once the read is blocked, and the retry uses the default budget. Two other tests that depended on speed were corrected. No assertion, Jest timeout or product code changed.

On GitHub Actions, `verify` runs gates one at a time and integration tests with 2 workers instead of 4. Failed tests are listed by name, kind and line, without assertion values. Other gates print their last lines without request logs and with credentials redacted.
