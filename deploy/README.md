# DataGuard HTTPS rehearsal and single-host demo

Run from repository root with Node 22.12+ and local Docker Compose supporting !reset and !override (2.24.4+). The overlays rely on the root compose.yaml and its named volumes. They target a synthetic viewer demo. The local test generates disposable credentials. It never imports a root certificate into the host.

    node deploy/rehearse.mjs

This builds the API image, seeds a disposable stack, checks HTTPS, security headers, cookies, setup credentials, both batches, the operator's incident flow, demo viewer redaction, denied writes and persistence after all containers are recreated. Only localhost port 18443 is published. The test tears down its own temporary Compose project and volumes. It also removes the test image. Inspect reports/https.json at the tested commit. With a current verification report and benchmark, run the evidence consistency check.

    node deploy/check-release.mjs

## Separate approved host only

Never run public deployment in a development checkout. Select a dedicated VM, verified DNS hostname, persistent disk and backups. Allow room for all services, the measured worker peak and rebuilds. Use a reviewed clean release checkout. Generate new secrets with scripts/init-env.mjs into a private owner-only file outside the build context. Do not reuse development secrets. Use fresh volumes. For existing deployments rotate database roles and user credentials in the actual services and rotate JWT signing material with a controlled restart. Back up first. Keep demo data synthetic. Use AI_MODE=off by default. Ensure the runtime API and worker do not receive owner or writer passwords.

Set DG_SITE to the exact public DNS hostname only, with no scheme, port, paths, whitespace or directives. Set DATAGUARD_IMAGE to a unique local release tag for that commit. Store both in the private env file. Review shell overrides. Use these files in order with a unique production project name.

    docker compose -p dg-demo --env-file /secure/dataguard.env -f compose.yaml -f deploy/compose.https.yaml -f deploy/compose.public.yaml config --quiet

For authorized deployments only, reuse that exact prefix for build api, up -d --wait api worker, --profile setup run --rm seed, then up -d --wait proxy. Restrict ingress while preparing the data. The proxy is the sole internet entry point on TCP 80 and 443. No upstream proxy is assumed. Caddy manages certificates in tls-state. Never expose database or API ports directly. Restrict administrative access separately. Verify public origin, readiness, redirects, secure cookies, operator workflow, denial of viewer mutations, no raw evidence for viewers and restart persistence. Complete both runs as operator before sharing. Check public viewer from a fresh session. Record SHA, origin, time and actual outcomes. Monitor disk, certificate renewal, backups, failed schedules, worker heartbeat and memory. No external availability is implied by local checks.

## Recovery

Before upgrading, stop new writes, drain the worker, take encrypted consistent backups of control PostgreSQL, source PostgreSQL and MongoDB, protect TLS state and credentials separately. Validate recovery into isolated volumes with compatible database versions, owners, roles, grants and migration state. Compare counts, both expected outcomes and persisted audit history. Retain the previous image tag and matching configuration. For compatible schema rollback restore that tag with the previous manifest and use up -d --no-build --wait. For incompatible changes restore the matched backup to fresh volumes, verify in isolation and cut over only after operator approval. Never run down -v on durable deployments.
