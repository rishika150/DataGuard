# DataGuard

DataGuard compares a business dataset held in two different databases, reports exactly where they disagree, and tracks each problem as an incident until someone resolves it.

The included example compares retail orders in PostgreSQL with a warehouse feed in MongoDB. **All data is synthetic.**

## What it does
- Runs eight deterministic checks: connectivity, schema contract, freshness, field validity, duplicate keys, row count, key coverage and amount match.
- Queues manual and scheduled runs in PostgreSQL, with retries, leases and recovery from worker crashes.
- Opens an incident for each failed check, with counts and up to 50 affected record ids.
- Offers a predefined, read-only diagnostic for an incident. It runs once, after an operator approves it.
- Records runs, approvals and incident changes in an audit log.

| Component | Status |
|---|---|
| PostgreSQL and MongoDB connectors | Tested against real servers |
| AI proposals (optional) | OpenAI provider implemented and tested against a local HTTP server. **Not verified with the live service.** Off by default; proposals are then rule-based and labelled that way |
| Oracle connector | Not implemented; shown as "Not configured" |
| HTTPS deployment | Rehearsed locally. Not deployed publicly |

## Run it locally
You need Docker with Compose, and Node.js 22.12 or later.

```sh
npm ci
npm run setup:env     # writes .env with random passwords; never overwrites an existing file
npm run stack:up      # builds the image, applies migrations, starts everything
npm run stack:seed    # loads the two demo batches; safe to repeat
```

Open <http://localhost:8080> and sign in with `SEED_OPERATOR_EMAIL` and `SEED_OPERATOR_PASSWORD` from `.env`. If port 8080 is taken, change both `APP_PORT` and `PUBLIC_ORIGIN` before starting.

`docker compose down` stops everything and keeps the data. Adding `-v` deletes it.

Then, under **Runs**, start each batch:

| | `demo-healthy` | `demo-affected` |
|---|---:|---:|
| Reference rows | 10,000 | 10,000 |
| Downstream rows | 10,000 | 9,975 |
| Missing keys | 0 | 30 |
| Duplicated keys / excess rows | 0 / 0 | 5 / 5 |
| Comparable amounts | 10,000 | 9,965 |
| Amount mismatches | 0 | 12 |
| Outcome | Pass | Fail, 4 incidents |

### Roles
| Role | Can do |
|---|---|
| Viewer | Read everything except staff identities and notes |
| Operator | Also start runs, update incidents, and approve and execute diagnostics |
| Admin | Also change schedules |

`DEMO_MODE=true` adds a password-free, read-only viewer sign-in.

## AI proposals
With `AI_MODE=openai`, a model may suggest which predefined diagnostic to run for an incident. It gets counts and check statuses, never records, credentials or free text. The answer must match a strict schema, cite evidence from the same run and use only figures it was given. An operator must approve it, and it runs once. If the model is unavailable or its answer is rejected, a rule-based proposal is used and the page says why.

Set `AI_MODEL` and `AI_API_KEY` in `.env` to enable it. Calls are billed by OpenAI and limited per day. Viewers and scheduled runs never call a model.

## Deploy
`npm run rehearse:https` starts a disposable copy behind a local HTTPS proxy on port 18443. It checks certificates, cookies, both batches, viewer restrictions and persistence, then removes everything. [deploy/README.md](deploy/README.md) describes a single-host deployment, and the [runbook](docs/RUNBOOK.md) covers troubleshooting, backup, restore and rollback.

## Test it
```sh
npx playwright install chromium   # once
npm run verify
```

`verify` builds, type-checks, lints, runs the unit, integration and browser suites, and audits production dependencies. It also starts a disposable copy of the full stack on port 18080 to test crash recovery (including a worker killed in the middle of a run), a source outage and persistence across a restart. It removes only the containers and volumes it created. Logs and a summary go to `reports/`. On GitHub Actions the gates run one at a time, and the log lists failed tests by name and line.

To run parts separately: `npm run test:unit`, `npm run verify:stack`, or `npm run build && npm run test:db:up && npm run test:integration` followed by `npm run test:db:down`.

## Benchmark
`npm run benchmark` times complete runs on the production image, in its own disposable stack. On an Apple M5 laptop, 20 runs per size:

| Records per source | Median | P95 |
|---:|---:|---:|
| 10,000 | 72 ms | 97 ms |
| 50,000 | 367 ms | 388 ms |
| 100,000 | 770 ms | 798 ms |

Each worker was warmed up with 2 runs first, and one worker ran the jobs one at a time. These are local figures, not a prediction for other environments. The [full report](docs/benchmarks/REPORT.md) covers read time, memory, method and hardware.

## API
All routes are under `/api/v1` and described in [docs/API.md](docs/API.md) and [`openapi.json`](openapi.json), which is generated from the schemas that validate requests. A running server also returns it to signed-in users at `/api/v1/openapi.json`. Mutations must send an `Origin` header that matches `PUBLIC_ORIGIN`, and `POST /runs` needs an `Idempotency-Key`.

## Layout
| Path | Contents |
|---|---|
| `apps/api` | API, worker, connectors, check engine, setup commands |
| `apps/web` | React interface |
| `packages/contracts` | Types, enums and request schemas shared by both |
| `db/migrations` | Control database schema and grants |
| `deploy` | HTTPS overlays, rehearsal and release checks |
| `tests` | Unit, integration and browser suites |

[System design](docs/SYSTEM_DESIGN.md) covers the architecture, failure behaviour, security boundaries and known limits. [Decisions](docs/DECISIONS.md) records the choices behind it. The [release report](docs/RELEASE_REPORT.md) lists what was verified and what was not. [Demo](docs/DEMO.md) has a 90-second walkthrough.
