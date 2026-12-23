# AUTHENTICATION

SplitPro uses NextAuth for authentication. At least one provider must be configured.
Username and password login is not supported.

## Supported providers

- Email (eight-digit code or single-use link)
- OAuth (Authentik, Google)
- OIDC (Keycloak, or other custom provider)

## Required environment variables

- `NEXTAUTH_SECRET`
- `NEXTAUTH_URL`
- `VERIFICATION_KEY` for email, independent of `NEXTAUTH_SECRET`. Generate each separately with `openssl rand -base64 32`.

Provider-specific variables are listed in [CONFIGURATION](CONFIGURATION.md).

## OIDC callback

For generic OIDC providers, the callback URL uses the lowercased value of the
`OIDC_NAME` env var as the provider segment of the path:

```
https://<your-domain>/api/auth/callback/<provider-name>
```

`<provider-name>` defaults to `oidc` when `OIDC_NAME` is not set. For example,
with `OIDC_NAME=tinyauth` the callback URL is:

```
https://<your-domain>/api/auth/callback/tinyauth
```

## Provider setup notes

### Email sign-in

Configure `FROM_EMAIL` and `EMAIL_SERVER_*`. Production uses TLS with certificate verification, implicit on port 465 and STARTTLS on other ports. Use the same HTTPS origin for `NEXTAUTH_URL` and the public login page. For an internal address set `NEXTAUTH_URL_INTERNAL` separately. Set `DISABLE_EMAIL_SIGNUP=true` to restrict access to existing accounts. Requests for unknown addresses then receive the normal acknowledgment without an email. Delivery time, throttling and outages can still make account activity observable.

Enter the eight-digit code, including any leading zeroes, or open the link and press **Confirm sign-in**. Both expire after ten minutes. The link carries an independent 32-byte token in a fragment, removed before confirmation. The form sends credentials only in the body of a same-origin POST with NextAuth's CSRF cookie and token. GET requests cannot redeem a link. Both methods rely on one mailbox and provide a single factor.

| Rolling window per normalized address | Sends | Checks against an active request |
| ------------------------------------- | ----: | -------------------------------: |
| One hour                              |     3 |                               10 |
| One day                               |     6 |                               30 |

PostgreSQL serializes changes per address. It holds a keyed SHA-256 digest for each credential, tied to the account, request and purpose. A successful check consumes both credentials. A replacement invalidates the previous pair when it commits. A refused resend leaves it usable. Delivery failures still count and revoke the affected request. Successful checks count too. HTTP 429 supplies `Retry-After` in seconds. A full table of 10,000 recently active addresses blocks additional addresses until capacity returns.

Operate **one application instance**. Startup invalidates all pending requests, including restored and legacy tokens. Existing sessions and current rate limits survive. A failed revocation prevents startup. After restoring a backup, review existing sessions separately. The [NixOS module](../nix/split-pro.md) supports automatic key generation or systemd credentials.

Keep request bodies, fragments, email and cookies out of proxy logs and analytics. Avoid email link tracking or rewriting. Case and surrounding spaces are ignored when finding an account. If multiple historical accounts normalize to the same address, sign-in for that address stops until the operator resolves the conflict. Accounts are never merged automatically.

### Google OAuth

- Create OAuth credentials at https://console.cloud.google.com/.
- Set the authorized redirect URI to:

```
https://<your-domain>/api/auth/callback/google
```

### OIDC (Authentik/Keycloak/custom)

- Ensure the issuer is correct for your provider.
- Configure the callback URL shown above.

## Troubleshooting

- If you see "No providers configured", check your env vars and redeploy.
- Callback URL mismatches are usually caused by incorrect `NEXTAUTH_URL`.
- If sign-in works locally but not in production, set `NEXTAUTH_URL_INTERNAL`.

## Locking down an instance

To prevent new user signups and keep a closed instance:

- Set `DISABLE_EMAIL_SIGNUP=true` to prevent email signups.
- Set `ENABLE_SENDING_INVITES=false` to block invite emails.

You can still allow access via trusted OAuth or OIDC providers.
