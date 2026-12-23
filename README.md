<div align="center">

<img src="./public/logo.svg" alt="" width="88" height="88">

<h1>split-pro-sec</h1>

**Share expenses with friends and keep the records on your own server.**

[Original SplitPro](https://github.com/oss-apps/split-pro) · [Differences](#differences-from-splitpro) · [NixOS](#nixos) · [Documentation](#documentation) · [MIT license](./LICENSE)

</div>

Split a dinner by shares, settle a group trip in more than one currency, or keep track of recurring bills. Friends can sign in by email and use the app from a browser or install it on their phone.

This is an independent fork of **[SplitPro](https://github.com/oss-apps/split-pro)** by OSS Apps and its contributors. [@hearot](https://github.com/hearot) maintains this fork. Thanks to the original team for the app, its NixOS module and the tests we build on.

> [!IMPORTANT]
> **Before upgrading** · These changes are in the fork's source. Check the [fork releases](https://github.com/hearot/split-pro-sec/releases) before deploying. Upstream images and inherited tags contain the original code. Email sign-in requires a separate verification key. Back up the database and uploads together before running the new migrations.

## Differences from SplitPro

The baseline is [SplitPro v2.2.0](https://github.com/oss-apps/split-pro/releases/tag/v2.2.0). Both projects support group balances, settlements, receipts, recurring expenses, multiple currencies and a native NixOS module.

| Area               | SplitPro v2.2.0                                            | split-pro-sec                                                                                                       |
| ------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Appearance         | Cyan accents in dark mode                                  | Lilac in dark mode and plum in light mode. Balance colors stay green and orange                                     |
| Project links      | Upstream project and hosted service                        | Self-hosted installation, with links to the fork and original source                                                |
| Email codes        | Five alphanumeric characters                               | Eight digits from Node’s cryptographic random number generator. PostgreSQL stores keyed digests                     |
| Sign-in links      | The link carries the code you can type                     | Independent 32-byte token, explicit confirmation and a CSRF-protected POST. Either method consumes both credentials |
| Expiry             | 24 hours                                                   | 10 minutes. A new accepted request or a server restart invalidates pending credentials                              |
| Limits             | No per-address attempt counter in the email flow           | 3 messages and 10 checks per hour, 6 messages and 30 checks per day. Rolling counters survive restarts              |
| Recurring expenses | The native module grants access to all PostgreSQL settings | The database supplies the calendar zone alone. Startup checks the owner and database of each job                    |
| Images             | Remote image hosts allowed by wildcard                     | Local images, generated avatar fallbacks and no Next.js image optimizer                                             |
| Distribution       | Upstream releases and container images                     | Nix flake and Docker builds from this checkout                                                                      |

## NixOS

The [module guide](./nix/split-pro.md) describes `services.split-pro`. Import `inputs.split-pro-sec.nixosModules.default` from the reviewed fork revision. The module selects the matching package.

- Choose a canonical HTTPS URL and configure at least one sign-in provider. For email use `auth.secretFile` and `auth.verificationKeyFile`, or let the module generate independent keys on first start.
- Use PostgreSQL with `pg_cron` for recurring expenses. If you already manage PostgreSQL, review the [database options](./nix/split-pro.md) before enabling local setup.
- Back up both the database and the upload directory. A database dump alone leaves out receipts and avatars.
- Before closing email registration, make sure the people who need access already have accounts.
- Run one application instance. Read [how sign-in and restarts work](./docs/AUTHENTICATION.md#email-sign-in) and the [upgrade instructions](./docs/CONFIGURATION.md#external-postgresql-prerequisites-pg_cron).

## Documentation

| Task                                         | Guide                                                                                                     |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Configure the server and email sign-in       | [Configuration](./docs/CONFIGURATION.md) · [Authentication](./docs/AUTHENTICATION.md)                     |
| Track recurring bills and convert currencies | [Recurring expenses](./docs/RECURRING_TRANSACTIONS.md) · [Exchange rates](./docs/CURRENCY_CONVERSIONS.md) |
| Connect a client or import data              | [REST API](./docs/API.md) · [Bank transactions](./docs/BANK_TRANSACTIONS.md)                              |
| Work on the code                             | [Contributing](./CONTRIBUTING.md) · [Testing](./docs/testing-strategy.md)                                 |

## Releases and attribution

Fork tags use the upstream version followed by `-sec.N`. Each release will identify its upstream base, changes and database migration requirements. The [original repository](https://github.com/oss-apps/split-pro) remains the place to follow upstream development.

Released under the [MIT license](./LICENSE). Copyright © 2024 OSS Apps.
