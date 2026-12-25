# System design

```
Browser ── HTTPS proxy ──> API + built SPA ──┐            API ── optional ──> OpenAI
          (deployed only)                    ├──> Control PostgreSQL
                              Worker ────────┘    catalog, run queue, results, incidents, audit
                                │
                         Connector registry
                          /             \
                 PostgreSQL source   MongoDB source
                    (read only)        (read only)
```

One codebase and image, two processes. The API validates, authorizes and records; the worker contacts sources. The one exception is an approved investigation, where the API runs a single bounded diagnostic through the same engine. If AI is enabled, the API is also the only process that contacts the provider.

## An AI proposal, end to end
1. An operator asks for a proposal. The API checks the role, a per-minute limit and that no other request of theirs is pending.
2. One transaction counts the last 24 hours of `AI_REQUESTED` audit events against the daily limits and adds this one.
3. The request is built from the stored results of that run: statuses, numeric metrics, configured field names, issue counts and sampling information. Text that a source controls is dropped, and the operator's question is not forwarded.
4. One HTTPS call, without tools, storage, redirects or retries, under one deadline (20 s by default) and with bounded output.
5. The answer must be a strict plan: ids equal to the server's, an operation allowed for this check, evidence from this run that includes the incident's own result, no unknown figure, record id, percentage, link, markup or query.
6. A valid plan is stored as an AI proposal. Otherwise the rule-based plan is stored with the reason. Either way an operator must approve it, and the fixed diagnostic runs once through the check engine.

## A run, end to end
1. `POST /runs` resolves ids to server-side configuration, freezes it on the run, and inserts the run and its audit event in one transaction. The idempotency key is unique per user.
2. A worker claims the run with `FOR UPDATE SKIP LOCKED`, setting a 120 s lease and a random `lease_token`.
3. Outside any transaction, each source is pinged, its schema discovered (for MongoDB, one bounded sample of the collection and one of the batch), and its batch read once (at most the cap plus one row).
4. Rows become canonical records. Invalid values become null plus a reason; nothing is coerced.
5. Pure rules turn the two batches into 13 results.
6. One transaction locks the run, checks the token, and writes results, incidents, snapshots, health, audit events and the outcome.

If a worker dies, its lease expires and another claims the run with a new token. If the first worker returns, its token no longer matches and nothing is published. Source reads may repeat; published effects do not.

## Failure semantics
| Situation | Result |
|---|---|
| Source down | Run COMPLETED, outcome ERROR, one CRITICAL incident, dependent checks INCONCLUSIVE |
| Batch over 100,000 rows | Row-based checks INCONCLUSIVE; never compared on a truncated read. The schema check is INCONCLUSIVE too, unless the rows read already show a violation |
| Both batches empty | FAIL against an expected count, otherwise INCONCLUSIVE |
| Worker error or time budget exceeded | Source reads cancelled, nothing published; retry after 5 s, then 15 s; FAILED after 3 attempts |
| Schedule with invalid configuration | Slot skipped and audited; other schedules and queued runs proceed |
| Worker shutdown | Active run gets 20 s, then its reads are cancelled and it is requeued |
| Worker crash | Reclaimed after lease expiry; FAILED if attempts are used up |

## Why these choices
- **PostgreSQL as the queue.** The run and its audit event commit together, so there is no dual write to keep consistent. A broker becomes worthwhile when workers must scale or fan out independently.
- **Canonical records rather than a cross-database join.** Both engines are reduced to the same types before comparison, so a rule is written once and tested without a database.
- **Missing keys and row totals are separate checks.** In the demo batch 30 keys are missing but the total is only 25 lower, because 5 duplicates hide part of the loss.
- **Investigations choose from a fixed list of operations.** Nothing accepts or generates query text, so there is no query to inject into.

## Security boundaries
- Separate accounts: schema owner (migrations), application (no DELETE, no writes to users or catalog, insert-only audit), source admins (seed step only) and source readers (SELECT or read only).
- Sources are named by environment key in a seeded catalog. No API accepts a host, table, field or query.
- Sessions are HS256 JWTs in an HttpOnly, SameSite=Lax cookie; role and enabled state are re-read on every request.
- Every mutation requires an `Origin` header equal to `PUBLIC_ORIGIN`. No CORS headers are sent.
- Driver errors are reduced to a category before they reach results, logs or responses.
- Compose publishes only the API, on loopback. Databases sit on an internal network. Application containers run as non-root with a read-only filesystem and no capabilities.

- An AI key is read only by the API process, sent only to a fixed address, and never logged. The provider's error text is discarded.
- Behind HTTPS, the proxy is the only published service. It runs with a read-only filesystem and one capability, to bind ports 80 and 443.

## Known limits
- The policy confirms that every figure in an AI explanation was supplied, not that the sentence is true. The explanation is labelled as a proposal for that reason.
- The two sources are not read from one distributed snapshot. Results are exact for immutable batches; live data would need watermarks or consistent snapshots.
- MongoDB schema is inferred from the 200 highest `_id` documents of the batch. Mapped fields are also checked on every row, but an additional field that only appears outside the sample goes unnoticed.
- Cancelling a MongoDB read closes its connection. The server may keep working on it until it notices or `maxTimeMS` expires.
- Batches are compared in memory, within the 100,000-row cap.
- Repeated failures are not merged: each failed check in each run opens an incident.
- The login rate limit is held in process memory (see D-11 in DECISIONS.md).
