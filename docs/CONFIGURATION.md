# CONFIGURATION

This guide covers the fork’s runtime settings. The [environment schema](../src/env.ts)
and [authentication checks](../src/server/auth.ts) define the required values.

## Required variables

### Database

- `POSTGRES_CONTAINER_NAME`: Docker container name used in compose setups.
- `POSTGRES_USER`: Database user.
- `POSTGRES_PASSWORD`: Database password.
- `POSTGRES_DB`: Database name.
- `POSTGRES_PORT`: Database port.
- `DATABASE_URL`: Full connection string used by the app.

For an external database, use a dedicated non-superuser role that owns the application's
tables and functions and can create objects in `public`.

#### External PostgreSQL prerequisites (pg_cron)

Configure the extension before the first start or upgrade. These examples use `splitpro` for
both the database and application role. Substitute your names where appropriate.

1. Add `pg_cron` to the server's preload list, preserving any other entries. It can manage
   only one database per PostgreSQL cluster. Choose the calendar zone for the whole instance.

   ```conf
   shared_preload_libraries = 'pg_cron'
   cron.database_name = 'splitpro'
   cron.timezone = 'UTC'
   cron.use_background_workers = on
   ```

   Reserve enough background workers for pg_cron and other extensions. Restart PostgreSQL
   after changing its configuration.

2. Connect to the application database with `psql` as its PostgreSQL administrator. On an
   upgrade from older setup instructions, revoke direct membership in `pg_read_all_settings`
   and any table-wide `UPDATE` and `REFERENCES` permissions previously granted on `cron.job`
   from the dedicated app role before applying the narrower grants.

   ```sql
   \set ON_ERROR_STOP on
   CREATE EXTENSION IF NOT EXISTS pg_cron;
   GRANT USAGE ON SCHEMA cron TO splitpro;
   GRANT SELECT, UPDATE (schedule), REFERENCES (jobid) ON cron.job TO splitpro;
   GRANT EXECUTE ON FUNCTION cron.alter_job(bigint, text, text, text, text, boolean) TO splitpro;
   SELECT current_database() AS db_name, current_setting('cron.timezone') AS zone \gset
   ALTER DATABASE :"db_name" SET splitpro.cron_timezone TO :'zone';
   ```

   The standard extension grants access to `cron.schedule`, `cron.unschedule` and
   `cron.job_run_details`. Row-level security restricts the jobs visible to each role.
   Migrations reference job IDs and rewrite schedules. Startup locks jobs and calls
   `cron.alter_job` to reconcile schedules.

3. Open a **new connection as the application role**. Verify that the zone matches the
   administrator's `SHOW cron.timezone` and that the second result is false.

   ```sql
   SHOW splitpro.cron_timezone;
   SELECT pg_has_role(current_user, 'pg_read_all_settings', 'MEMBER')
      OR has_column_privilege('cron.job', 'command', 'UPDATE')
      OR has_column_privilege('cron.job', 'username', 'UPDATE');
   ```

4. Start the packaged fork to run migrations. With existing expenses from before the
   date-only migration, use the app's built-in runner. Running `prisma migrate deploy`
   directly would execute the upstream backfill that reads the protected `cron.timezone`
   setting. The runner adapts that pending migration in memory and keeps its original
   checksum. On an already migrated 2.2.0 database a new migration updates the function
   used by existing jobs.

After changing `cron.timezone` or restoring a database, repeat the administrator's
`SELECT ... \gset` and `ALTER DATABASE` commands before reconnecting the app and any
connection pool. The database setting is a copy. A stale copy can shift recurrence dates.
See [Checking pg_cron](RECURRING_TRANSACTIONS.md#checking-pg_cron) to verify the result.

If startup reports an incomplete Prisma migration, stop the service and inspect the
migration history before retrying. This read-only query lists unfinished attempts.

```sql
SELECT migration_name, started_at
FROM public._prisma_migrations
WHERE finished_at IS NULL AND rolled_back_at IS NULL
ORDER BY started_at;
```

An interrupted deployment may have changed the schema or some rows already. Preserve the
current database and uploads, recover the last verified consistent backup into a clean
database, and check the matching uploads before starting the packaged fork. Avoid editing
the migration history by hand or replaying partially applied SQL. The packaged runner
also rejects migration records marked as rolled back.

If your deployment sits behind a NAT/firewall/proxy that can silently drop idle TCP connections (leaving the pool with dead sockets that hang instead of erroring), add `connect_timeout` and `socket_timeout` (seconds) to `DATABASE_URL` so Prisma gives up on a stale connection instead of hanging indefinitely - e.g. `?connect_timeout=5&socket_timeout=5`. `/api/readyz`'s own query timeout only bounds queries that reach Postgres; it can't help if the socket itself is dead. See [docker/README.md#health-checks](../docker/README.md#health-checks) for `/api/healthz`/`/api/readyz` details and example probe configuration.

### Authentication (NextAuth)

- `NEXTAUTH_SECRET`: Secret used to sign tokens. Generate with `openssl rand -base64 32`.
- `VERIFICATION_KEY` protects the two email credentials. Generate it separately with another invocation of `openssl rand -base64 32`. Required with `EMAIL_SERVER_HOST`. See [Email sign-in](AUTHENTICATION.md#email-sign-in) for expiration, limits and restart behavior.
- `NEXTAUTH_URL`: Canonical app URL (used for callbacks and absolute URLs).
- `NEXTAUTH_URL_INTERNAL`: Optional internal URL for server-side calls when the app cannot reach `NEXTAUTH_URL`.

At least one provider must be configured. SplitPro does not support username/password.

### App behavior

- `DEFAULT_HOMEPAGE`: Sets the landing page route, e.g. `/home` or `/balances`.
- `ENABLE_USER_DISCOVERY`: Default `false`. Show an “Other users” section in the expense participant picker, including hidden friends and users without shared expenses. Excludes yourself and deleted accounts. Enable for private instances where all users may discover each other; this does not add friends to the balance dashboard.
- `ENABLE_SENDING_INVITES`: Enable email invites (requires SMTP config).
- `DISABLE_EMAIL_SIGNUP`: Disable email magic-link signup for new users.
- `UPLOAD_MAX_FILE_SIZE_MB`: Maximum receipt upload size in MB. Used by both client-side pre-check and server-side upload limit. This is also the max size target for image compression, so increase it if you see bad resolution/quality. Default: `10`.
- `UPLOAD_DIR`: Directory for uploaded receipts and avatars. Default: `uploads` in the app's working directory (`/app/uploads` in Docker). Set it when the app directory is read-only, e.g. on NixOS.
- `API_KEYS_MAX_PER_USER`: Maximum number of [REST API](API.md) keys a user can create. Default: `10`.

## Optional variables

### Recurring expenses (pg_cron)

See [Recurring transactions](RECURRING_TRANSACTIONS.md) for configuration and deployment instructions.

### Cache cleanup (pg_cron)

- `CLEAR_CACHE_CRON_RULE`: Cron rule for cache cleanup jobs in database `cron.timezone` (UTC by default).
- `CACHE_RETENTION_INTERVAL`: Postgres interval string that defines how long cached data can remain unused.

For time-zone behavior, see [Recurring transactions](RECURRING_TRANSACTIONS.md).
Standard cron ranges, lists and steps are supported; see the
[pg_cron documentation](https://github.com/citusdata/pg_cron#cron-syntax).

### SMTP (email provider)

Used for magic-link login and invites.

- `FROM_EMAIL`: Sender address.
- `EMAIL_SERVER_HOST`: SMTP host.
- `EMAIL_SERVER_PORT`: SMTP port.
- `EMAIL_SERVER_USER`: SMTP user.
- `EMAIL_SERVER_PASSWORD`: SMTP password.
- `EMAIL_TLS_REJECT_UNAUTHORIZED` defaults to true. Only a loopback test sink outside production may opt out explicitly. Production requires trusted TLS on every SMTP connection.

### Bank integrations

#### Plaid (recommended)

- `PLAID_CLIENT_ID`: Plaid client id.
- `PLAID_SECRET`: Plaid secret.
- `PLAID_ENVIRONMENT`: `sandbox`, `development`, or `production`.
- `PLAID_COUNTRY_CODES`: Country codes list (per Plaid docs).
- `PLAID_INTERVAL_IN_DAYS`: Lookback window for fetching transactions (default 30 days).

#### GoCardless (deprecated)

- `GOCARDLESS_COUNTRY`
- `GOCARDLESS_SECRET_ID`
- `GOCARDLESS_SECRET_KEY`
- `GOCARDLESS_INTERVAL_IN_DAYS`

### OAuth providers

#### Shared OAuth settings

- `OAUTH_AUTO_REDIRECT`: Optional flag. When set to `true`, the sign-in page automatically redirects when exactly one OAuth provider is configured and no other authentication providers are enabled. This applies to Google, Authentik, Keycloak, and generic OIDC.

#### Google

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`

#### Authentik

- `AUTHENTIK_ID`
- `AUTHENTIK_SECRET`
- `AUTHENTIK_ISSUER`: Must include the application slug, no trailing slash.

#### Keycloak

- `KEYCLOAK_ID`
- `KEYCLOAK_SECRET`
- `KEYCLOAK_ISSUER`: Must include the realm, e.g. `https://keycloak/realms/My_Realm`.

#### Generic OIDC

- `OIDC_NAME`: Lowercase provider name (used for IDs and icons).
- `OIDC_CLIENT_ID`
- `OIDC_CLIENT_SECRET`
- `OIDC_WELL_KNOWN_URL`: OpenID well-known discovery URL.
- `OIDC_ALLOW_DANGEROUS_EMAIL_LINKING`: Optional flag to allow email-based account linking.

### Web push notifications

Push notifications are disabled until VAPID keys are configured. Without them, the in-app notification toggle has no effect.

To enable push notifications:

1. Generate a VAPID keypair, either with `npx web-push generate-vapid-keys --json` or the online tool at https://vapidkeys.com
2. Set these env vars in `.env`:
   - `WEB_PUSH_PUBLIC_KEY` — generated public key
   - `WEB_PUSH_PRIVATE_KEY` — generated private key
   - `WEB_PUSH_EMAIL` — contact email as a bare address (e.g. `you@example.com`); the app prepends `mailto:` automatically
3. Redeploy or restart your container.
4. If you previously toggled notifications off in the PWA or system settings, re-enable them after redeploying.

### Feedback email

- `FEEDBACK_EMAIL`

### Currency conversions

- `CURRENCY_RATE_PROVIDER`: `frankfurter`, `openexchangerates`, or `nbp`.
- `OPEN_EXCHANGE_RATES_APP_ID`: Required if using Open Exchange Rates.

## Minimal examples

### Email-only auth

```bash
DATABASE_URL="postgresql://postgres:strong-password@localhost:5432/splitpro"
NEXTAUTH_SECRET="<generated>"
VERIFICATION_KEY="<generated separately>"
NEXTAUTH_URL="https://splitpro.example.com"
FROM_EMAIL="SplitPro <no-reply@example.com>"
EMAIL_SERVER_HOST="smtp.example.com"
EMAIL_SERVER_PORT="587"
EMAIL_SERVER_USER="smtp-user"
EMAIL_SERVER_PASSWORD="smtp-password"
```

### Google OAuth

```bash
DATABASE_URL="postgresql://postgres:strong-password@localhost:5432/splitpro"
NEXTAUTH_SECRET="<generated>"
NEXTAUTH_URL="https://splitpro.example.com"
GOOGLE_CLIENT_ID="<client-id>"
GOOGLE_CLIENT_SECRET="<client-secret>"
```

### OIDC (Keycloak)

```bash
DATABASE_URL="postgresql://postgres:strong-password@localhost:5432/splitpro"
NEXTAUTH_SECRET="<generated>"
NEXTAUTH_URL="https://splitpro.example.com"
OIDC_NAME="keycloak"
OIDC_CLIENT_ID="<client-id>"
OIDC_CLIENT_SECRET="<client-secret>"
OIDC_WELL_KNOWN_URL="https://keycloak.example.com/realms/My_Realm/.well-known/openid-configuration"
```

## Security notes

- Rotate `NEXTAUTH_SECRET` if it is ever exposed.
- Prefer `_FILE` suffix env vars when deploying with Docker secrets (supported for all values).
- in order to lock down your instance, you should configure either your OAuth/ OIDC provider to only allow trusted users, or disable email signups and invites with `DISABLE_EMAIL_SIGNUP=true`.
