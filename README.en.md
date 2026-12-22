# KiteDock

[简体中文](README.md) · **English**　|　[Website](https://kitedock.garychang.cn/en.html) · [Tour](https://kitedock.garychang.cn/en.html#tour) · [Changelog](https://kitedock.garychang.cn/en.html#changelog) · [npm](https://www.npmjs.com/package/kitedock) · [AGPL-3.0](LICENSE)

**KiteDock is a self-hosted screen casting tool for coding agents.** Cast Codex, DeepSeek Harness, OpenCode and Antigravity windows from a Mac to a browser. Check progress, type a follow-up or approve a change from a phone or another computer. Tasks keep running on the Mac, so you can pick up where you left off without copying files or installing dependencies on another device.

[![KiteDock canvas showing the Codex weather card conversation and temperature conversion code in DeepSeek Harness, with both history sidebars open](docs/assets/canvas.png)](https://kitedock.garychang.cn/en.html#tour)

*Both windows were captured from the actual desktop clients. The device and conversations use scripted demo data.*

[Quick start](#quick-start) · [Apps and streams](#apps-and-streams) · [Browser controls](#browser-controls) · [Client management](#client-management) · [Relay deployment](#relay-deployment) · [Security and revocation](#security-and-revocation) · [Development and releases](#development-and-releases)

## Quick start

1. **Prepare your relay.** Deploy on a [NAS](#deploy-on-a-nas) or [server](#deploy-on-a-server) with HTTPS and Microsoft sign-in. If you already have a relay, sign in at its domain and select Add computer under My devices.
2. **Pair the Mac.** Install Node.js 22 or later. Replace the example hostname with your own and run these commands on the Mac. Follow the device code sign-in prompt.

   ```sh
   npm install --global kitedock --registry=https://registry.npmjs.org
   kitedock device login mirror.example.org --name "Home Mac"
   ```

3. **Start casting.** Save your work first. KiteDock may restart an app if local debugging is off. Use both names for the layout above or specify a single app.

   ```sh
   kitedock control codex dsh
   ```

4. **Connect in a browser.** Sign in to your relay with the same account. Choose a Mac, an app and a stream, then click Start control (开始控制). Click **+** for the second app. Choose **Infinite canvas** (无限画布), then **Multi-app** (多应用).

Keep your Mac awake and online with the terminal running. Press Ctrl+C to stop casting. Anyone authorized to control a window can type and approve requests that may access files or run commands. See [Security and revocation](#security-and-revocation).

## Apps and streams

| Mac app | Command | Streams |
| --- | --- | --- |
| Codex | `kitedock control codex` | DOM and frames |
| DeepSeek Harness | `kitedock control dsh` | DOM and frames |
| OpenCode desktop | `kitedock control opencode` | Single-window frames |
| Antigravity standalone | `kitedock control antigravity` | Single-window frames |

**Codex and DeepSeek Harness** use a local debugging port. The client connects to a ready port or launches the app. If debugging is off, KiteDock requests a normal quit and restarts the app on a random loopback port. Handle any save prompts on the Mac. KiteDock does not force a quit on timeout. Checking status or reloading the browser will not restart an app. If debugging is ready but the window is missing, open its main window.

**OpenCode and Antigravity** require the standalone desktop apps, macOS 14+, Xcode Command Line Tools (`xcode-select --install`) and client and relay version 0.9.0 or later. Grant Screen Recording and Accessibility to the trusted terminal under System Settings → Privacy & Security, then restart the terminal. These permissions apply system-wide and can be revoked later.

Launch each native app and keep one visible main window on the active desktop. The first run builds a Swift helper locally. It supports clicks, scrolling, text and common editing keys over PNG frames. DOM mode, remote zoom, quality settings, terminal UIs and Antigravity IDE are unsupported. Hiding a window or opening more main windows can break the connection.

Run `kitedock` for interactive pairing and app selection. See `kitedock control --help` and `kitedock device --help` for grouped commands. Separate app names with spaces.

```sh
kitedock control codex dsh
kitedock control opencode antigravity
kitedock control codex dsh opencode antigravity
kitedock control stop
```

Legacy commands such as `kitedock codex`, `kitedock dsh`, `kitedock opencode`, `kitedock antigravity` and `kitedock start --apps dsh,codex` still work. Both `kitedock all` and `kitedock control all` share only Codex and DeepSeek Harness.

<details>
<summary>Stream details, quality and limitations</summary>

- **DOM** rebuilds a script-free document, then sends changes. The viewer previews hover and vertical scrolling locally and corrects them from the Mac. Larger updates can be compressed. Images travel in chunks so input stays responsive. External assets, native dialogs and some selections may be incomplete.
- Canvas, iframe, webview, embed and object previews use local WebP snapshots of up to six visible regions. The client checks one region about every 300 ms during activity, backs off on static views and speeds up after input. Text in these snapshots cannot be selected directly. Protected content, separate windows and native views may be missing.
- Loaded images can include off-screen content. The client encodes static WebP and deduplicates images within a connection. Cache limits are 256 entries or 16 MiB, with a maximum edge of 2,048 pixels and 2 MiB per encoded image. Disconnecting or changing streams clears the cache. Try frames for animation and CSS backgrounds.
- **Frames** reproduce the app's rendered pixels. For Codex and DeepSeek Harness, choose Balanced (WebP), Fast (lower resolution and quality) or Lossless (PNG) under the magnifier. The client falls back to PNG if WebP is unavailable. Newer clients can keep four frames in flight and prioritize the latest frame under congestion. Check your network provider's [traffic limits](https://developers.cloudflare.com/fundamentals/reference/policies-compliances/delivering-videos-with-cloudflare/) before sustained high-volume use.

</details>

## Browser controls

### Multi-app infinite canvas

Click the four-way arrow for a single window. Enable Move to drag the canvas and zoom with the wheel. Disable it to interact with the app. You can also middle-drag, hold Ctrl or Command while scrolling, or pan and pinch with two fingers. Click the percentage to fit and center. Click × to exit. Canvas zoom is local.

With two or more tabs, choose Multi-app to display DOM and frame streams together. The first click on an inactive window selects it. The blue outline marks the only window receiving input. Tabs can also select a window. Extra connections use more bandwidth and processing power. Exiting multi-app mode keeps only the active connection. Reloading starts in single-app mode.

The device list refreshes every 15 seconds while visible. Use **+** to add a tab or click the stream name to change modes. Each tab represents one app on one Mac. By default only the active tab connects. Tab order, device IDs, app names and modes are stored per account in localStorage. Click a saved tab to reconnect. Disconnect keeps the tab, while × removes it. Only one viewer controls an app at a time. Explicit takeover disconnects the previous viewer.

<details>
<summary>Single-window example with a Codex conversation and file changes</summary>

[![Single Codex window with demo content](docs/assets/readme.png)](https://kitedock.garychang.cn/en.html#tour)

</details>

### Input and remote clipboard

Both streams support input methods such as Pinyin. Only committed text is sent. On mobile, tap a recognized DOM editor to open the keyboard. For frames or unrecognized editors, tap the destination first, then use the toolbar keyboard to compose a draft. Inserting text and pressing Enter are separate actions.

While working in the remote window, use Command or Ctrl with A, C, X, V and Z to select all, copy, cut, paste and undo. Use Command+Shift+Z, Ctrl+Shift+Z or Ctrl+Y to redo. These operations use the Mac clipboard. The visible draft editor keeps local shortcuts.

DOM mode displays the caret and selection for text areas, text, search, phone and URL fields, and rich editors. Long-press to select a word and drag to extend it. The toolbar shows the target and selection length. Read-only text can be copied. Password fields hide selections and disable copying and cutting. Recheck the destination if focus or the selection changes.

Previewing the most recent clipboard text explicitly transfers up to 32,768 UTF-16 code units to the viewer. Copy it locally or insert it into a draft. Closing the panel clears the preview. Other apps may have placed sensitive information on the clipboard.

Basic clipboard support requires 0.13.0 or later on both ends. Selection checks and insertion receipts require 0.15.0 or later. An unchanged draft clears after a confirmed DOM insertion. Frames, older clients and missing receipts leave the draft intact. Check the destination before retrying. KiteDock does not resend it automatically.

### Menus, zoom and reconnects

Right-clicks reach the remote app. In-page menus can appear in the stream. Separate macOS menus may only appear on the Mac.

The magnifier controls remote app zoom from 67% to 200% where supported. Disconnecting restores the layout. The browser can fit the image or use its original size. Refreshing a stream keeps other tabs, sign-in and unsent drafts. Sent input is never replayed.

Hidden tabs pause supported DOM connections for up to 90 seconds. Input resumes after synchronization. Expired or invalid sessions resync fully. Frame streams and older clients reconnect when visible again. A manual stop stays stopped.

Use the moon or sun to change the viewer theme independently of the Mac. The avatar opens account and device management. The toolbar reports round-trip time through the relay every five seconds, excluding rendering. Large DOM snapshots arrive in chunks with progress receipts and a maximum wait of 90 seconds. Keep callback URLs private when reporting sign-in errors.

## Client management

### Sign in and pair

Verify web sign-in first. The Add computer guide supplies commands for your relay. Existing offline computers can skip pairing. Adding another Mac to the same account needs no allowlist change.

Enter the one-time code from the terminal on the indicated Microsoft page for [personal](https://www.microsoft.com/link) or [organization](https://microsoft.com/devicelogin) accounts. Check the application owner and account, and only approve requests you initiated. Never send anyone the code. Use `--no-open` to open the browser manually.

The relay verifies the token signature, issuer, audience, expiry and tenant. Ownership uses the tenant and Microsoft [object ID](https://learn.microsoft.com/entra/identity-platform/id-token-claims-reference). Device credentials are local to `~/.kitedock/device.json`. Do not copy this file between machines. Each local user pairs to one relay at a time.

Run `kitedock device rename "Work Mac"` or pass `--name` when sharing. Names must be unique within an account and use 1–40 Chinese characters, letters, digits, spaces, periods, underscores or hyphens. Renaming preserves pairing and live connections. Omitting the initial name generates an alias. Static devices retain the administrator's ID.

When migrating from 0.3.x, back up the volume and unpair with the old client first. Migrate both ends to the Microsoft-based 0.4.x series before continuing. Previous GitHub sign-ins and device credentials do not migrate automatically.

### Stop casting and switch servers

| Command | Effect |
| --- | --- |
| `kitedock control stop` | Stop this local user's shares, including reconnects. Keep apps running and devices paired. |
| `kitedock device status` | Show the paired server, device name and account ID. |
| `kitedock control status` | Check app ports and windows, even before pairing. |
| `kitedock status` | Show both status reports. |
| `kitedock device logout` | Revoke pairing and remove local credentials. |
| `kitedock device logout --local` | Clear the local pairing if the old server is offline. Revoke the old record when available. |
| `kitedock device login new.example.org` | Replace the local pairing only after sign-in succeeds. The old server retains its record. |

Changing or clearing the pairing stops shares that use the previous credentials. Start sharing again after switching.

### Update the CLI

From 0.14.0, run `kitedock update --check` to check or `kitedock update` to install the latest stable version. For earlier versions first run `npm install -g kitedock@latest --registry=https://registry.npmjs.org`. Updating preserves pairing and running shares. Stop the old share with Ctrl+C and start it again to use the new code. Arrange a backup connection before stopping your only remote link.

An interactive session checks npm for updates at most once a day per Mac user. It sends no pairing data, app content or relay address. Set `NO_UPDATE_NOTIFIER=1` to opt out. CI and noninteractive sessions skip notices by default.

## Relay deployment

The Mac initiates an outbound WSS connection. Browsers connect to the same relay. No inbound port is needed on the Mac. The relay handles screen contents and input, so choose a trusted host.

### Deploy on a NAS

Use Docker Compose v2 on Linux amd64 or arm64, a Cloudflare-managed domain and a Microsoft account. This path needs no inbound router ports.

1. Place [compose.yaml](compose.yaml) and [.env.example](.env.example) together in a private directory. Copy the template to `.env` with mode 600.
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

Compose uses mirrors for KiteDock, cloudflared and Caddy and pins multi-architecture image digests. Update tags and digests together. To use upstream registries, enable the corresponding overrides from [.env.example](.env.example), pull and start again. Remove the overrides to return to the mirrors.

### Deploy on a server

Use the same tunnel setup or point an A or AAAA record to the host and expose TCP 80 and 443 to Caddy. Use [compose.direct.yaml](compose.direct.yaml) with the same Microsoft and public origin settings. Omit the tunnel token. Keep port 8080 private and run only one ingress.

```sh
docker compose -f compose.direct.yaml config --quiet
docker compose -f compose.direct.yaml up -d
```

Both configurations use the `kitedock-data` volume. Stop the old relay and back up the entire volume before migration. Restore permissions, domain, OAuth app and allowlist before changing DNS. Avoid `docker compose down -v`, which deletes device records. Changing the domain also requires updating the callback and public origin and signing in again.

### Server updates with GitHub Actions

The optional [Deploy relay workflow](.github/workflows/deploy.yml) updates an existing Linux Compose deployment over Azure OIDC or SSH while preserving local settings and volumes. Automatic deployment is opt-in. See the [deployment and rollback guide](deploy/README.md) in Chinese.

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
- Local processes may access debugging ports. Quit and reopen debugging-enabled apps normally to close those ports after sharing. The CLI runs in the foreground and installs no background service.

## Development and releases

Run `npm ci && npm test` for simulated desktop, authentication, WebSocket and input tests. `npm start` runs an unauthenticated loopback development service. Keep it off public tunnels. Production uses `relay.js`.

Pushing main builds the CLI artifact and the GHCR main image. A version tag such as `v0.15.0` must match package.json and publishes versioned and latest images. The npm workflow uses [trusted publishing](https://docs.npmjs.com/trusted-publishers/) via GitHub Actions OIDC. Override the image with `KITEDOCK_IMAGE`.

[Roadmap](https://kitedock.garychang.cn/en.html#todo) · [Releases](https://github.com/GaryChangCN/kitedock/releases)

## License

KiteDock source code is licensed under the [GNU Affero General Public License, version 3 only](LICENSE) (`AGPL-3.0-only`). Third-party names, trademarks, icons and application interfaces belong to their respective owners.
