# Public relay with Microsoft sign-in

[Back to README](../README.en.md) · [简体中文](public.md)

## Before deployment

The Mac initiates an outbound WSS connection. Browsers connect to the same relay. No inbound port is needed on the Mac. The relay handles screen contents and input, so choose a trusted host.

### Deploy on a NAS

Use Docker Compose v2 on Linux amd64 or arm64, a Cloudflare-managed domain and a Microsoft account. This path needs no inbound router ports.

1. Place [compose.yaml](../compose.yaml) and [.env.example](../.env.example) together in a private directory. Copy the template to `.env` with mode 600.
2. Create a [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/get-started/) with a dedicated hostname such as `mirror.example.org` pointing to `http://relay:8080`. Set `TUNNEL_TOKEN` and `PUBLIC_ORIGIN=https://mirror.example.org` without a trailing slash. Preserve Host and disable forced caching, script rewriting and request body logging.
3. Register an application in [Microsoft Entra](https://entra.microsoft.com/). For personal accounts choose an audience supporting them. Set the Web redirect URI to `https://mirror.example.org/auth/callback` using your hostname. For a single organization use a single-tenant app and set `MICROSOFT_TENANT_ID` to its directory GUID. Only Microsoft's global cloud is supported.
4. Set `MICROSOFT_CLIENT_ID` and put the client secret **value** in `MICROSOFT_CLIENT_SECRET`. Record its expiration. Enable public client flows for [CLI device codes](https://learn.microsoft.com/entra/identity-platform/v2-oauth2-device-code). Normal sign-in requests `openid profile`.
5. Leave `MICROSOFT_ALLOWED_IDS` empty initially and run the commands below. Access is denied by default. Sign in through the browser, copy your own object ID from the denial page and set the allowlist. Separate verified IDs with commas. Recreate the relay with `docker compose up -d --force-recreate relay` and sign in again.

```sh
docker compose config --quiet
docker compose pull
docker compose up -d
docker compose ps
```

Compose uses mirrors for KiteDock, cloudflared and Caddy and pins multi-architecture image digests. Update tags and digests together. To use upstream registries, enable the corresponding overrides from [.env.example](../.env.example), pull and start again. Remove the overrides to return to the mirrors.

### Deploy on a server

Use the same tunnel setup or point an A or AAAA record to the host and expose TCP 80 and 443 to Caddy. Use [compose.direct.yaml](../compose.direct.yaml) with the same Microsoft and public origin settings. Omit the tunnel token. Keep port 8080 private and run only one ingress.

```sh
docker compose -f compose.direct.yaml config --quiet
docker compose -f compose.direct.yaml up -d
```

Both configurations use the `kitedock-data` volume. Stop the old relay and back up the entire volume before migration. Restore permissions, domain, OAuth app and allowlist before changing DNS. Avoid `docker compose down -v`, which deletes device records. Changing the domain also requires updating the callback and public origin and signing in again.

### Server updates with GitHub Actions

The optional [Deploy relay workflow](../.github/workflows/deploy.yml) updates an existing Linux Compose deployment over Azure OIDC or SSH while preserving local settings and volumes. Automatic deployment is opt-in. See the [deployment and rollback guide](../deploy/README.md) in Chinese.

### One-time invitations

From the relay's Compose directory, issue an invitation and deliver the link and code privately.

```sh
docker compose exec -T relay node invite.js issue guest@example.org
```

The recipient opens `/invite`, enters the email and code and signs in with the matching Microsoft account. This flow also requests the email claim. Aliases may differ. The single-use code expires in 24 hours. Reissuing replaces the unused code. The relay stores its digest until binding, then uses the tenant and object ID for subsequent access.

```sh
docker compose exec -T relay node invite.js revoke guest@example.org
```

Revocation needs no restart. Sessions authorized solely by the invitation close on the next heartbeat. Remove any separate object ID allowlist entry and recreate the relay to withdraw that grant too. Revocation preserves pairing records.

## Security and revocation

- Web login uses Microsoft OIDC, state, nonce and PKCE. Activity renews a 30-day session at most once every five minutes. Polling and heartbeats do not renew it. Signing out revokes the browser session and disconnects it.
- Persist SQLite with a volume or `KITEDOCK_DB`. It stores session credential hashes, account and application identifiers, display information and expiry. Raw cookies and Microsoft tokens are not stored. Existing in-memory sessions need one fresh sign-in after migration.
- Removing an offline computer from the list clears its local tabs but preserves pairing. It returns on reconnect or can be restored from device management. Unpairing revokes credentials and stops active connections. Run `kitedock device logout` to clear an obsolete local record before pairing again.
- Legacy static devices use `DEVICE_KEYS` and `DEVICE_ACCESS`. In multi-user mode assign every device using `device:objectID+objectID` and separate devices with commas. Remove old static entries after migrating to OAuth.
- TLS terminates at Caddy or Cloudflare. The TLS endpoint and relay administrators can access plaintext. DOM snapshots may include off-screen content. Protect accounts with MFA and keep credentials, logs, database files, browser exports and deployment settings private.
- Local processes may access debugging ports. Quit and reopen debugging-enabled apps normally to close those ports after sharing. Pairing on macOS enables a background service at login. Run `kitedock service stop` to stop and disable it.
