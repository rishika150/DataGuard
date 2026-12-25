# Operations runbook

Commands run from the repository root. Set these once per shell, with your own project name and env file:

```sh
export DATAGUARD_IMAGE=dataguard:<release tag>
dc() { docker compose -p <project> --env-file <env file> -f compose.yaml "$@"; }
```

For an HTTPS deployment add `-f deploy/compose.https.yaml -f deploy/compose.public.yaml` to the function, in that order. [deploy/README.md](../deploy/README.md) covers the first installation.

**Never run `down -v` on a stack whose data matters.** It deletes the volumes.

## Check health
| Question | Look at |
|---|---|
| Is the API ready? | `GET /health/ready` returns 200 |
| Is the worker alive? | Footer of any page, or `dc ps`: the worker is healthy while its heartbeat is recent |
| What happened to a request or run? | `dc logs api worker`, then search for the `requestId` or `runId`. Logs are JSON, one event per line |
| Who did what? | Audit page, as an operator |

## Troubleshooting
| Symptom | Cause and action |
|---|---|
| `Invalid configuration: NAME`, or a message naming a variable, at start | The value is missing or not allowed. Values are never printed |
| `AI_MODE=openai requires AI_API_KEY` | Set `AI_API_KEY` and `AI_MODEL`, or go back to `AI_MODE=off` |
| Every action returns 403 `ORIGIN_REJECTED` | The address in the browser differs from `PUBLIC_ORIGIN` |
| Sign-in works but the session is lost at once | `PUBLIC_ORIGIN` is https but the page is opened over http, so the browser drops the Secure cookie |
| 429 at sign-in | Too many failures. Wait for the window to pass. Restarting the API clears the counter |
| `setup:env` says `.env already exists` | It never overwrites. Use the existing file, or give another path |
| Editing `SEED_*_PASSWORD` changes nothing | Those values only apply when an account is created. See "Change passwords" |
| Runs stay queued | The worker is down. `dc up -d --wait worker`; queued runs continue |
| Run outcome is ERROR | A source was unreachable or unreadable. Check it with `dc ps`, then start a new run |
| Checks are INCONCLUSIVE | A prerequisite failed, or the batch exceeds 100,000 rows. The summary says which |
| Run state is FAILED | Three attempts were used. The run shows a category; the worker log has the matching `runId` |
| "AI unavailable" on a proposal | `aiCode` names the reason. The rule-based proposal is still usable. Nothing is retried automatically |
| "AI limit reached" | `AI_USER_DAILY_LIMIT` or `AI_DAILY_LIMIT` was used up in the last 24 hours. Failed calls count |

## Turn AI on or off
Set `AI_MODE=openai`, `AI_MODEL` and `AI_API_KEY` in the env file, then `dc up -d --wait api`. Only the API container receives the key. Calls are billed by the provider, so set a spending limit there too. To stop all calls, set `AI_MODE=off` and run the same command; existing proposals are kept.

The provider path has been tested against a local HTTP server, not the live service. Make one proposal and check its label before relying on it.

## Change passwords
**An account:**
```sh
export ACCOUNT_EMAIL=<email>
read -rs ACCOUNT_PASSWORD && export ACCOUNT_PASSWORD   # 12 characters or more
dc run --rm -e ACCOUNT_EMAIL -e ACCOUNT_PASSWORD migrate node apps/api/dist/setup/set-password-main.js
unset ACCOUNT_PASSWORD
```
Sessions that are already open last until they expire, 60 minutes by default. To end them all at once, replace `JWT_SECRET` and recreate the API.

**The application's database account:** change `CONTROL_APP_PASSWORD`, then `dc up -d --wait`. The migrate step applies it to the role.

**The read-only source accounts:** change `SOURCE_*_READER_PASSWORD`, run `dc --profile setup run --rm seed`, then `dc up -d --wait`.

**Database owner and admin accounts:** the env file only sets these on an empty volume. Change the role in the database first, then the env file.

## Back up
Stop the API and worker so that the three databases agree. The dumps contain account hashes and business data: encrypt them and keep them away from the host. Store the env file separately.

```sh
umask 077
dc stop api worker
dc exec -T control-db pg_dump -U dataguard_owner -d dataguard -Fc > control.dump
dc exec -T source-postgres pg_dump -U source_admin -d retail -Fc > source.dump
dc exec -T source-mongodb sh -c 'mongodump --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin -d ops --archive --gzip' > mongo.gz
dc start api worker
```

## Restore
Always restore into a **new project** with its own env file and empty volumes, check it, and only then switch over. The first commands create the roles that the dumps refer to.

```sh
dc up -d --wait control-db source-postgres source-mongodb
dc run --rm migrate
dc --profile setup run --rm seed
dc exec -T control-db pg_restore -U dataguard_owner -d dataguard --clean --if-exists --single-transaction --exit-on-error < control.dump
dc exec -T source-postgres pg_restore -U source_admin -d retail --clean --if-exists --single-transaction --exit-on-error < source.dump
dc exec -T source-mongodb sh -c 'mongorestore --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --drop --nsInclude "ops.orders" --archive --gzip' < mongo.gz
dc up -d --no-build --wait
```

Restored accounts keep the passwords they had when the backup was made. Check that the numbers of runs, incidents and audit events match, then run both demo batches.

## Upgrade and roll back
1. Keep the previous image tag and env file, and take a backup.
2. Build the new release under a new tag: `dc build api`.
3. `dc up -d --wait`. Migrations run once, before the API and worker start.

To roll back, set `DATAGUARD_IMAGE` to the previous tag, check out that release's Compose files, and run `dc up -d --no-build --wait`. Migrations are never undone, so check compatibility first:

| Going back to a release before | Works? |
|---|---|
| Migration 0003 (AI outcome on proposals) | Yes. The previous release (`cfc2342`) was started on a database with 0003 applied and became healthy. Reasons for past AI fallbacks are not shown there |
| An earlier migration | Restore the backup into a new project |

## Capacity
- A 100,000-row comparison needs about 540 MiB in the worker, and an approved diagnostic does the same work in the API. No memory limits are set. Allow for both, two PostgreSQL servers and MongoDB, whose cache is limited to 0.5 GB.
- One worker runs one job at a time. [Benchmarks](benchmarks/REPORT.md) show how long runs take on one laptop.
- The HTTPS overlay limits logs to 50 MB per container. The databases grow with every run; nothing is deleted automatically.
