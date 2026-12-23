# Docker setup for split-pro-sec

## Production Docker Compose setup

Use Docker with Compose v2 and a complete checkout of
[split-pro-sec](https://github.com/hearot/split-pro-sec). The
[Compose file](prod/compose.yml) builds the application from the
[Dockerfile](../Dockerfile) at the root of that checkout. Copying the Compose file
alone leaves the source files outside the build context.

1. Select the fork revision you intend to deploy. Keep private files and backups
   outside the source tree. Compose loads runtime settings from `docker/prod/.env`.
2. Configure [the database and authentication](../docs/CONFIGURATION.md). For an
   existing installation, keep the same Compose project name and database settings.
   Back up the database and uploads together before changing versions.
3. From the repository root, build and start one application instance.

```bash
cd docker/prod
docker compose up -d --build
```

By default the application listens on port 3000. Use the same command in
`docker/prod` after updating the checkout. The project still uses the `database`
and `uploads` volumes and the same PostgreSQL image. Check the existing volume
names before upgrading if you previously used a custom project name or overrides.
Keep the volumes when replacing containers.

The bundled PostgreSQL image initializes `POSTGRES_USER` as a database administrator
on a fresh volume. If `DATABASE_URL` uses that account, the app has administrator
access. To use a restricted role, follow the
[external database setup](#external--managed-postgresql-non-superuser).

### Test the production deployment

Run the smoke tests from the repository root.

```bash
pnpm test:docker                             # Build and smoke-test this checkout
pnpm test:docker --e2e                       # Also run Chromium E2E against the production image
pnpm test:docker --image "$TEST_IMAGE"       # Optionally pull a trusted application image
```

Smoke checks use Bash, Git, curl, Docker and Compose 2.24.4+. Without pnpm, use
`bash scripts/test-production-compose.sh`. The harness uses the production Compose file with
an isolation override, disposable volumes, generated configuration, and loopback-only ports.
It builds both repository Dockerfiles, matching the database version from production Compose.
`--image` selects a published application image while still building the database image locally.
It checks health/readiness, migrations, static assets, `pg_cron`, and persistence after container
recreation, then tears down the test stack. Diagnostics remain under
`test-results/production-compose/`. The production Compose CI workflow also runs Chromium E2E.

See [Testing strategy](../docs/testing-strategy.md#production-docker-compose-tests) for E2E
requirements, image compatibility, cleanup, and CI options.

## Rootless application deployment

The image includes a non-root `node` user, but keeps the default Dockerfile user unchanged for
compatibility. To run only the Splitpro application as that user, add `user: node` to the
`splitpro` service in `docker/prod/compose.yml`:

```yaml
services:
  splitpro:
    user: node
```

You can use the numeric identity instead:

```yaml
services:
  splitpro:
    user: '1000:1000'
```

Receipts are stored in `/app/uploads`. The image prepares this directory for the `node` user, so
new named volumes work without additional setup. If you use a bind mount, make sure the host
directory is writable by UID/GID `1000:1000` before starting the application:

```bash
mkdir -p uploads
chown -R 1000:1000 uploads
```

This runs the application process without root privileges. Running Docker itself in rootless mode
is a separate host-level configuration.

### Minimal .env example

```bash
POSTGRES_USER="postgres"
POSTGRES_PASSWORD="strong-password"
POSTGRES_DB="splitpro"
DATABASE_URL="postgresql://postgres:strong-password@postgres:5432/splitpro"
NEXTAUTH_SECRET="<generated>" # you can use `openssl rand -base64 32` to generate a strong secret
NEXTAUTH_URL="http://localhost:3000"
# See https://developers.google.com/identity/protocols/oauth2
GOOGLE_CLIENT_ID="<client-id>"
GOOGLE_CLIENT_SECRET="<client-secret>"
```

## Other options

For a standalone application container, build the image from the repository root
with `docker build -t split-pro-sec:local .`. Pass the runtime environment to the
container, mount uploads and prepare the
[external PostgreSQL database](#external--managed-postgresql-non-superuser) before startup.

### Kubernetes

Some community members have successfully deployed Splitpro on Kubernetes. You can check out their deployments:

- https://github.com/gravelfreeman/talos/blob/main/clusters/main/kubernetes/apps/splitpro/app/helm-release.yaml

## Migrating instance

To migrate your instance it is sufficient to copy the `.env` file, your uploads volume directory, as well as to migrate your database.

For v1 to v2 upgrades, see [docs/MIGRATING_FROM_V1.md](../docs/MIGRATING_FROM_V1.md).

#### DB backup

```bash
docker exec -t <postgres container name> pg_dumpall -c -U postgres > splitpro_backup.sql
```

#### DB restore

```bash
cat splitpro_backup.sql | docker exec -i <postgres container name> psql -U postgres
```

Make sure to adjust the database name and user if you are not using the default `postgres` user or database. Also, the above restore command should be run on a clean database.

## Authentication

Splitpro uses NextAuth with email, OAuth, and OIDC providers. Configure at least one provider and ensure `NEXTAUTH_URL` matches the URL you will access in the browser.

See [docs/AUTHENTICATION.md](../docs/AUTHENTICATION.md) for details.

## Health checks

SplitPro exposes two unauthenticated HTTP endpoints for orchestrators/load balancers:

- `GET /api/healthz` — Liveness check. Always returns `200 { "status": "ok" }` once the process
  is up. Deliberately does not touch the database, so a database outage won't trigger a restart
  loop across all replicas.
- `GET /api/readyz` — Readiness check. Runs a bounded (3s) query against Postgres and returns
  `200 { "status": "ok" }` if it succeeds, or `503 { "status": "error", ... }` otherwise. Use this
  to gate traffic routing, not process restarts.

`docker/prod/compose.yml` already wires up a `healthcheck` on the `splitpro` service using `/api/healthz`, the same way the `postgres` service uses `pg_isready`:

```yaml
services:
  splitpro:
    healthcheck:
      test: ['CMD', 'wget', '--spider', '-q', 'http://127.0.0.1:${PORT:-3000}/api/healthz']
      interval: 30s
      timeout: 5s
      retries: 3
```

Example Kubernetes probes:

```yaml
livenessProbe:
  httpGet:
    path: /api/healthz
    port: 3000
readinessProbe:
  httpGet:
    path: /api/readyz
    port: 3000
```

See [docs/CONFIGURATION.md](../docs/CONFIGURATION.md) for the `connect_timeout`/`socket_timeout`
`DATABASE_URL` options that complement `/api/readyz`'s own query timeout.

## Recurring transactions (pg_cron)

See [Recurring transactions](../docs/RECURRING_TRANSACTIONS.md) for requirements, configuration and deployment instructions.

### External / managed PostgreSQL (non-superuser)

Have the database administrator follow the
[PostgreSQL prerequisites](../docs/CONFIGURATION.md#external-postgresql-prerequisites-pg_cron)
before starting the fork. The application role owns its schema objects and manages its
own jobs. It needs `cron.alter_job` and column-specific permissions for migrations.
Remove the old `pg_read_all_settings` grant. The administrator copies the calendar zone
to `splitpro.cron_timezone` on the database and refreshes it after a restore or zone change.

Start the fork image to apply the migrations automatically. Its bundled runner handles
expenses from before the date-only migration with restricted permissions.

## Receipt storage

Receipts are stored locally. Make sure the `uploads` volume is mounted so files persist across restarts (see `docker/prod/compose.yml`).
