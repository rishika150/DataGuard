# API

Same origin as the interface, JSON only. The full machine-readable contract is [`openapi.json`](../openapi.json); it is generated from the schemas that validate requests, and `npm run verify` fails if the two differ.

## Conventions
- **Session.** `POST /api/v1/auth/login` sets an HttpOnly cookie. Every route needs it except health, login, logout and the demo sign-in.
- **Origin.** Every mutation must send an `Origin` header equal to `PUBLIC_ORIGIN`, otherwise 403.
- **Lists** return `{items, total, page, pageSize}`. `pageSize` defaults to 20 and is at most 100. Unknown parameters are refused.
- **Errors** are always `{error: {code, message, requestId}}`. Quote `requestId` when searching the logs.
- **Times** are UTC in ISO 8601. Ids are UUIDs.

## Routes
Paths are under `/api/v1`, except health. "Viewer" means any signed-in role.

| Route | Role | Notes |
|---|---|---|
| `GET /health/live`, `GET /health/ready` | none | Ready checks the control database and its schema |
| `POST /auth/login`, `POST /auth/logout`, `GET /auth/me` | none / none / viewer | Failed sign-ins are rate limited (429) |
| `POST /auth/demo` | none | Read-only session. Only with `DEMO_MODE=true` |
| `GET /dashboard` | viewer | Aggregates and the latest completed run per batch |
| `GET /sources`, `/sources/:id` | viewer | Health and schema snapshots. No connection details |
| `GET /datasets`, `/datasets/:id/batches`, `/checks` | viewer | Configured scopes and rules |
| `POST /runs` | operator | `{datasetId, batchId}` and an `Idempotency-Key` header. Returns 202. The same key with the same body returns the same run; with another body, 409 |
| `GET /runs`, `/runs/:id`, `/runs/:id/results` | viewer | Filter by state, outcome, trigger, dataset, batch; results by code, scope, status |
| `GET /incidents`, `/incidents/:id` | viewer | Staff identities and notes are null for viewers |
| `POST /incidents/:id/acknowledge` | operator | 409 unless open |
| `POST /incidents/:id/resolve` | operator | `{note}`, required |
| `POST /incidents/:id/investigations` | operator | Creates one proposal. See below |
| `GET /incidents/:id/investigations` | viewer | History |
| `POST /investigations/:id/approve` | operator | Once per proposal |
| `POST /investigations/:id/execute` | operator | Approved proposals only. Repeats return the stored result; 409 while running; 504 if the sources are too slow, and the approval stays valid |
| `GET /schedules` / `PATCH /schedules/:id` | viewer / admin | `{enabled, intervalSeconds}`, at least 60 seconds |
| `GET /audit` | viewer | Actor and request id are null for viewers |

## Investigation proposals
The response holds `investigation`, a rule-based `report` and `ai` (mode and a message for the operator). `investigation.origin` says who chose the diagnostic, and `aiOutcome` says what happened to the model's part:

| `aiOutcome` | `origin` | Meaning |
|---|---|---|
| `OFF` | `DETERMINISTIC` | `AI_MODE=off`; no model was called |
| `PROPOSED` | `AI` | A model answer passed the policy. `provider` and `model` are recorded |
| `UNAVAILABLE` | `DETERMINISTIC` | No usable answer: timeout, network, credentials, throttling or provider error |
| `REJECTED` | `DETERMINISTIC` | An answer arrived and failed the policy, or the model refused |
| `LIMITED` | `DETERMINISTIC` | The daily limit was reached; no model was called |

`aiCode` gives the reason as a fixed code, such as `AI_TIMEOUT` or `PLAN_FIGURE_UNKNOWN`. A second request while a model is still answering returns 409 `PROPOSAL_IN_PROGRESS`. The optional `question` field is validated but never sent to a model.
