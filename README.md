# DataGuard · Order reconciliation across PostgreSQL and MongoDB

**How can a warehouse feed be 25 rows short when 30 orders are missing?**

I built DataGuard to check whether each retail order in PostgreSQL reaches a MongoDB warehouse feed exactly once, with the right amount. It flags discrepancies and gives operators the order IDs they need to investigate.

**TypeScript · NestJS · React · PostgreSQL · MongoDB · Docker Compose · GitHub Actions**

[Run locally](#run-locally) · [90-second demo](docs/DEMO.md) · [System design](docs/SYSTEM_DESIGN.md) · [API](docs/API.md) · [Benchmarks](docs/benchmarks/REPORT.md)

![DataGuard overview showing 13 passing checks and four open incidents](docs/screenshots/overview.webp)

*The latest batch passed all 13 checks. Four incidents from an earlier batch are still open.*

## What the row count missed

In the synthetic demo, PostgreSQL holds **10,000 orders** and MongoDB holds **9,975 rows**. A row count alone suggests a shortfall of 25. Comparing order IDs reveals what happened.

| Finding | What the comparison uncovered |
|---|---|
| Missing orders | IDs 1–30 never reached the warehouse. |
| Duplicate orders | IDs 31–35 each appear twice. Those five extra rows hide part of the loss. |
| Amount differences | IDs 36–47 exist in both databases, but their amounts differ. |

For each duplicated ID, there are two possible amounts to compare. DataGuard skips those five IDs instead of picking a row arbitrarily. Of the **9,965 orders** with a one-to-one match, **12 have different amounts**.

The run opens four incidents, one each for row count, key coverage, duplicate keys and amount matching. Each incident includes counts and up to 50 affected IDs so an operator can start investigating.

![Four incidents for the affected batch covering duplicate keys, row count, missing IDs and mismatched amounts](docs/screenshots/incidents.webp)

<details>
<summary>Walk through the app in six screenshots</summary>

#### 1. Sign in as an operator

![DataGuard sign-in page](docs/screenshots/sign-in.webp)

#### 2. Check the two read-only connections

![Sources showing PostgreSQL as the reference and MongoDB as the downstream feed](docs/screenshots/sources.webp)

#### 3. Compare the two demo batches

Both runs completed. The affected batch failed four data checks even though the worker finished successfully.

![Run history showing 13 of 13 checks passing for the healthy batch and 9 of 13 for the affected batch](docs/screenshots/runs.webp)

#### 4. Inspect the healthy run

![Healthy run with 10,000 matching amounts and details of connectivity, schema and freshness checks](docs/screenshots/healthy-run.webp)

#### 5. Review open incidents alongside recent runs

![Overview showing equal row counts for the healthy batch and outstanding incidents from the affected batch](docs/screenshots/reconciliation.webp)

#### 6. Follow the audit trail

![Audit events showing operator requests, system outcomes and incident creation times](docs/screenshots/audit.webp)

</details>

## Run locally

Install Node.js 22.12 or later and Docker with Compose. Start Docker, then run the following from a terminal.

```sh
git clone https://github.com/rishika150/DataGuard.git
cd DataGuard
npm ci
npm run setup:env
npm run stack:up
npm run stack:seed
```

Open [localhost:8080](http://localhost:8080). Sign in with the values of `SEED_OPERATOR_EMAIL` and `SEED_OPERATOR_PASSWORD` from the generated `.env` file. Keep this file private. The demo uses synthetic data and needs no cloud account or AI key.

### Try both batches

In **Runs**, start `demo-healthy` and then `demo-affected`. Eight types of checks produce 13 results because some checks run separately on each source.

| Batch | Results passed | Missing IDs | Duplicate groups | Amount mismatches | New incidents |
|---|---:|---:|---:|---:|---:|
| `demo-healthy` | 13/13 | 0 | 0 | 0 | 0 |
| `demo-affected` | 9/13 | 30 | 5 | 12 | 4 |

Open **Incidents** and select **Amount match**. Acknowledge the incident, request a diagnostic, review the proposal and approve it. Execute the read-only diagnostic once, then open **Audit** to see who approved it and when it ran.

Run `docker compose down` to stop the stack and keep the data. If port 8080 is busy, update both `APP_PORT` and `PUBLIC_ORIGIN` in `.env` before starting.

## Architecture

```mermaid
flowchart LR
    UI[React dashboard] --> API[NestJS API]
    API --> DB[(PostgreSQL control database)]
    DB -->|Claim run| W[Worker]
    P[(PostgreSQL orders)] -->|Read only| W
    M[(MongoDB warehouse)] -->|Read only| W
    W -->|Save results and incidents| DB
```

- **Queue and recovery.** The API queues a run and logs the request in a single transaction in a separate PostgreSQL database. A worker claims the job for a limited time. If another worker takes over after a crash, the original worker can no longer publish results.
- **Consistent comparisons.** The worker converts each source to a common record format. It checks connectivity, schema, freshness, field validity and duplicate keys on each source, then compares row counts, key coverage and amounts across sources.
- **Incomplete data.** The worker compares batches in memory. If a source exceeds 100,000 rows, DataGuard marks the comparison `INCONCLUSIVE` so a partial read cannot pass.
- **Access control.** Viewers can inspect results with staff identities and notes hidden. Operators can start runs and investigate incidents. Admins can also manage schedules.

### Optional AI assistance

Diagnostics use rules by default. With `AI_MODE=openai`, a model can recommend one of six predefined diagnostics. It receives structured check results and counts. Raw orders, credentials and the operator’s question stay out of the request.

The API validates the proposal against the run’s evidence. If validation fails or the provider is unavailable, DataGuard records the reason and falls back to rules. Both paths require operator approval. The model cannot write or execute SQL.

The provider integration has been tested with a local HTTP mock. Live OpenAI calls remain unverified and may incur charges if enabled with `AI_MODEL` and `AI_API_KEY`.

## Local performance

One worker processed runs sequentially, with 20 measured runs per batch size. At **100,000 records per source**, the median run took **770 ms** and the 95th percentile was **798 ms**.

| Records per source | Median | P95 |
|---:|---:|---:|
| 10,000 | 72 ms | 97 ms |
| 50,000 | 367 ms | 388 ms |
| 100,000 | 770 ms | 798 ms |

These measurements cover local reconciliation runs. They exclude API latency and concurrent traffic. See the [benchmark report](docs/benchmarks/REPORT.md) for the hardware, methodology and memory usage.

## Verification

```sh
npx playwright install chromium
npm run verify
```

[GitHub Actions](https://github.com/rishika150/DataGuard/actions/workflows/ci.yml) runs verification on pushes to `main` and release branches, and on pull requests. Checks cover the build, OpenAPI consistency, production dependency audit, type checking, linting, unit tests, integration tests and browser tests. The stack tests also exercise worker crashes, source outages and persistence across restarts.

| Command | Purpose |
|---|---|
| `npm run benchmark` | Reproduce the local benchmark in a separate stack. |
| `npm run rehearse:https` | Exercise the demo behind a local HTTPS proxy with Docker Compose 2.24.4 or later. |
| `npm run check:release` | Check the saved release evidence against the current commit. |

## Further reading

- [Engineering decisions](docs/DECISIONS.md) and [system design](docs/SYSTEM_DESIGN.md)
- [API guide](docs/API.md) and [OpenAPI specification](openapi.json)
- [Deployment guide](deploy/README.md) and [operations runbook](docs/RUNBOOK.md)
- [Release report](docs/RELEASE_REPORT.md) with verification scope and known limitations

**Scope.** The demo runs locally with PostgreSQL and MongoDB. The HTTPS setup has been tested locally. There is no public instance or Oracle connector.
