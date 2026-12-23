# split-pro-sec {#module-services-split-pro}

This module packages [split-pro-sec](https://github.com/hearot/split-pro-sec), a fork of
[SplitPro](https://github.com/oss-apps/split-pro). Import `inputs.split-pro-sec.nixosModules.default`
from a pinned fork revision. Both the module and its default package come from that input.

## Basic usage {#module-services-split-pro-basic-usage}

A minimal setup with a local PostgreSQL database, email sign-in and an nginx proxy:

```nix
{
  services.split-pro = {
    enable = true;
    url = "https://split.example.com";
    email = {
      from = "splitpro@example.com";
      server = {
        host = "smtp.example.com";
        port = 587;
        user = "splitpro";
        passwordFile = "/run/secrets/split-pro/smtp-password";
      };
    };
    nginx = {
      enable = true;
      hostName = "split.example.com";
    };
  };

  services.nginx.virtualHosts."split.example.com" = {
    enableACME = true;
    forceSSL = true;
  };
}
```

Set the listening address with `port` and `host`, and uploads with `uploads.directory` and
`uploads.maxFileSizeMb`. The managed nginx proxy, `openFirewall` and the systemd sandbox use
these options too, so the matching variables (`PORT`, `HOSTNAME`, `UPLOAD_DIR`,
`UPLOAD_MAX_FILE_SIZE_MB`) are reserved: values for them in `environmentFiles` are ignored.

SplitPro refuses to start without at least one sign-in provider: email (`email.server.host`)
or one of the `auth.*` OAuth providers.

`NEXTAUTH_SECRET` is generated on first start into `/var/lib/split-pro/nextauth-secret` unless
you provide `auth.secretFile` or disable `autoGenerateSecrets`. Web push keys are generated the
same way when `pushNotifications.email` is set.

With SMTP configured, the module generates a second key in
`/var/lib/split-pro/verification-key`. To supply both keys explicitly, set
`autoGenerateSecrets = false` and use two different files.

```nix
{
  services.split-pro = {
    autoGenerateSecrets = false;
    auth.secretFile = "/run/secrets/split-pro/session";
    auth.verificationKeyFile = "/run/secrets/split-pro/verification";
  };
}
```

Generate each value independently with `openssl rand -base64 32`. Use a runtime path
string for the verification key. Inline values and Nix store paths are rejected. Keep
one application instance. See [email sign-in](../docs/AUTHENTICATION.md#email-sign-in)
for the effects of restarts and restores.

## Secrets {#module-services-split-pro-secrets}

Every secret option `foo` has a matching `fooFile` option. Prefer the file option, because
plain values end up world-readable in the Nix store. The files are passed to the service as
systemd credentials, so they can be owned by root, as files from sops-nix or agenix usually are.

For anything else, `environmentFiles` takes files with `KEY=value` lines, such as a sops
template. Values from these files override the typed options, and the `*File` options override
these files in turn.

## Database {#module-services-split-pro-database}

By default (`database.createLocally = true`) the module creates a database and role named
`split-pro` on the local PostgreSQL and connects over the Unix socket in `/run/postgresql` with
peer authentication. The connection uses the port from `services.postgresql.settings.port`. If
you moved the socket with `unix_socket_directories`, set `database.socketDir` to match.
With `database.configurePgCron`, the module sets up
[pg_cron](https://github.com/citusdata/pg_cron) for recurring expenses. It copies the
calendar zone to `splitpro.cron_timezone` on the application database, so the application
role can calculate dates without membership in `pg_read_all_settings`.
For roles created by the module, setup revokes the direct grant from previous releases.
Setup fails if the role still has this privilege, including through inherited membership.
The module disables superuser jobs by default for the whole PostgreSQL cluster. Check
other scheduled tasks on shared servers before enabling this configuration.

### External database {#module-services-split-pro-database-external}

To use any other server, disable `database.createLocally` and point the module at the server.
SplitPro then builds `DATABASE_URL` when it starts, so the password never ends up in the Nix
store:

```nix
{
  services.split-pro.database = {
    createLocally = false;
    host = "db.example.com"; # or the directory of a Unix socket, such as "/run/postgresql"
    port = 5432;
    name = "splitpro";
    user = "splitpro";
    passwordFile = config.sops.secrets."split-pro/db-password".path;
  };
}
```

For TLS or other connection parameters, put a complete connection URL in an environment file
instead. A `DATABASE_URL` from `environmentFiles` takes precedence over `database.host`:

```nix
{
  services.split-pro = {
    database.createLocally = false;
    # Contains DATABASE_URL=postgresql://splitpro:<url-encoded password>@db.example.com:5432/splitpro?sslmode=require
    environmentFiles = [ config.sops.templates."split-pro.env".path ];
  };
}
```

In that URL, percent-encode special characters in the user name and password (`@` is `%40`,
`/` is `%2F`). The module does that for you with `database.host`.

Follow the [external PostgreSQL setup](../docs/CONFIGURATION.md#external-postgresql-prerequisites-pg_cron)
before starting the service. Example settings for a dedicated server follow.

```ini
shared_preload_libraries = 'pg_cron'
cron.database_name = 'splitpro'
cron.timezone = 'UTC'               # the time zone recurrence.time is interpreted in
cron.use_background_workers = on
cron.enable_superuser_jobs = off
cron.max_running_jobs = 8
max_worker_processes = 24           # must exceed cron.max_running_jobs plus other workers
```

Background workers let jobs run without a separate passwordless connection. On an external
server, restart PostgreSQL after changing the zone and have the administrator copy the new
value to the application database before reconnecting SplitPro. Repeat this step after a
restore. Remove any existing grant of `pg_read_all_settings` from the dedicated role.

If that server is this machine's `services.postgresql`, but this module doesn't create the
database, set `database.configurePgCron = true` and the module does this setup for you. Also set
`database.name` and `database.user` if they aren't `split-pro`, for example
`database.name = "splitpro";` and `database.user = "splitpro";` for the URL above. The module
doesn't read them from `DATABASE_URL`. Remove any `pg_cron` entry
you already have in `services.postgresql.settings.shared_preload_libraries`.

Recurring expenses run at `recurrence.time` in pg_cron's `cron.timezone`.
`recurrence.timeZone` sets that zone only when the module configures pg_cron.

## Migrating from the Docker image {#module-services-split-pro-migrating}

You can keep the existing database: set `DATABASE_URL` to its connection URL, as described
above. SplitPro applies any pending schema migrations on start.

The database refers to uploaded receipts and avatars by file name, so the files have to move
too. The Docker image
keeps them in `/app/uploads`, usually a volume or bind mount such as
`/var/lib/splitpro/uploads`. With the container stopped:

```console
# systemctl stop split-pro
# mkdir -p /var/lib/split-pro
# cp -aT /var/lib/splitpro/uploads /var/lib/split-pro/uploads
# chown -R split-pro:split-pro /var/lib/split-pro/uploads
# systemctl start split-pro
```

Or keep the old location with `uploads.directory = "/var/lib/splitpro/uploads";` and only
change the ownership. The container usually ran as a different UID.
