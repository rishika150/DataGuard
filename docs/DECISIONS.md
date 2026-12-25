# Decisions

Interpretations and additions made while implementing the v1.0 specification. None removes a requirement or changes the architecture. Items marked **review** add something the specification does not name.

## D-01 Dependency versions
Pinned to exact versions in `package-lock.json`.
- **NestJS 11**, not 12: version 12 ships as ESM only, and the Jest and decorator toolchain here is CommonJS.
- **TypeScript 5.9**, not 7: `ts-jest` and `typescript-eslint` do not support 7.
- **MongoDB driver 7.10**: the 6.x line has an unpatched critical advisory (GHSA-qmhq-mh7j-xr7c), and 8.0 needs a newer Node 22 than the base image guarantees.
- Jest runs with `--experimental-vm-modules` because the MongoDB driver loads `os` through a dynamic import. Production code does not need the flag.

## D-02 Additional columns and one table (**review**)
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

## D-08 AI mode
Only `AI_MODE=off` is implemented in this wave. `openai` and `anthropic` stop startup with a clear message. Proposals are rule-based, labelled `DETERMINISTIC`, and pass the same strict plan policy an untrusted proposal would. That policy also refuses reasons that look like queries, accepting that some innocent wording is refused.

## D-09 What viewers can see (**review**)
Because a viewer may be an anonymous demo visitor, audit actors, trace ids, incident staff emails and resolution notes are withheld from that role.

## D-10 Demo button
The login page must know whether demo mode is on before anyone signs in. The API writes a boolean into a `<meta>` tag of `index.html`, which avoids adding a public endpoint to the API contract.

## D-11 Login rate limit
Counters live in API process memory: per address and account, and per address. This is correct for the single API replica in this release and resets on restart. More replicas would need shared storage.
