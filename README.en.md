# KiteDock

[简体中文](README.md) · **English**　|　[Website](https://kitedock.garychang.cn/en.html) · [Tour](https://kitedock.garychang.cn/en.html#tour) · [Changelog](https://kitedock.garychang.cn/en.html#changelog) · [npm](https://www.npmjs.com/package/kitedock) · [AGPL-3.0](LICENSE)

**KiteDock is a self-hosted screen casting tool for coding agents.** Cast Codex, DeepSeek Harness and VS Code windows from a Mac to a browser. Check progress, type a follow-up or approve a change from a phone or another computer. Tasks keep running on the Mac, so you can pick up where you left off without copying files or installing dependencies on another device.

[![KiteDock canvas showing the Codex weather card conversation and temperature conversion code in DeepSeek Harness, with both history sidebars open](docs/assets/canvas.png)](https://kitedock.garychang.cn/en.html#tour)

*Both windows were captured from the actual desktop clients. The device and conversations use scripted demo data.*

[Quick start](#quick-start) · [Apps and streams](#apps-and-streams) · [Browser controls](guides/usage.en.md) · [Pairing codes](guides/lan.en.md) · [OAuth deployment](guides/public.en.md) · [Commands](#commands) · [Development](#development-and-releases)

## Quick start

Choose how people sign in. Both options offer the same casting features.

| Mode | Best for | Access |
| --- | --- | --- |
| **Pairing code** | Personal use, a trusted LAN or a [local NAS](guides/lan.en.md#docker-compose) | A browser password and an eight-digit code for each new Mac. Everyone shares device access |
| **Microsoft OAuth** | Internet access and separate user accounts | Sign in with the same approved account on the Mac and in the browser. Use a [NAS tunnel](#deploy-on-a-nas) or [server](#deploy-on-a-server) |

Already have an OAuth relay? [Pair directly](#existing-public-relay). Pairing codes also work [behind an HTTPS proxy](guides/lan.en.md#https-reverse-proxy).

### Pairing code mode

This example uses a LAN. **Trusted networks only.** Default HTTP traffic is unencrypted. Anyone with the password can operate every paired device. Never expose the LAN port to the internet. Switching an existing Mac pairing stops its previous shares. Arrange another way to reach it first.

1. **Start the relay.** We recommend Node.js 24. Pairing code mode requires KiteDock 0.16.0 or later. Install the CLI on the Mac, then keep the relay terminal open.

   ```sh
   npm install -g kitedock@latest
   kitedock relay pairing
   ```

   Note the URL and generated access password. If you have several network interfaces, specify the address with `kitedock relay pairing 192.168.1.20`. You can also [run without a global install](guides/lan.en.md).

2. **Pair the Mac.** Open another terminal. Replace the sample URL with the full URL from step 1.

   ```sh
   kitedock device login http://192.168.1.20:8080 --name "Home Mac"
   ```

   In the page that opens, enter the password and the eight-digit code from the terminal. Wait for `Paired`. Pairing is a one-time step.

3. **Start casting in the browser.** After pairing, the macOS service starts automatically and the pairing terminal can close. Select your Mac and an app in My devices, then click Start casting. If local debugging is off in a running Codex, DeepSeek Harness or VS Code instance, save your work before confirming a restart.

4. **Open the URL on your phone.** Sign in with the relay password. Choose the Mac, app and stream under My devices (我的设备). Click Start control (开始控制). Add a second app with **+**, then choose Infinite canvas (无限画布) → Multi-app (多应用).

Keep the Mac awake and online with the relay running. Stop casting in the dashboard to keep the app open. After a relay restart, sign in again in the browser. Paired devices are retained.

### Existing public relay

Use Node.js 22 or later. Replace the example hostname with your relay domain and follow the Microsoft device sign-in prompt. Save your work before casting. Sign in with the same account in the browser.

```sh
npm install -g kitedock
kitedock device login mirror.example.org
```

### Install the console

Open your relay over HTTPS and choose **Install app** (安装应用) at the top right of the sign-in or My devices page. On iPhone and iPad, open the relay in Safari and choose **Share → Add to Home Screen**. For an HTTP address on your LAN, use the browser directly.

The installed console opens in its own window and still needs a connection to the relay. It keeps no offline cache of screen frames, session content or clipboard data. After a relay upgrade, reload or reopen the console to get the new version.

## Apps and streams

Web management requires an updated relay and CLI. Already paired? Stop the old foreground share first, then run `kitedock service start` once. Choose apps and streams in **My devices**.

| Mac app | Capture | Streams |
| --- | --- | --- |
| Codex | CDP | DOM and frames |
| DeepSeek Harness | CDP | DOM and frames |
| VS Code desktop | CDP | DOM or frames per window |

- **DOM** is good for reading code and selecting text. Switch to **frames** for layout issues, images or animation.
- VS Code uses local CDP. Casting covers current and future workbench windows. Add projects separately with **+**, then choose **Infinite canvas → Multi-app** to view them side by side. Restarting VS Code affects every window.
- [Infinite canvas](guides/usage.en.md#multi-app-infinite-canvas) supports pan, zoom and mixing both stream types. By default, only the active tab stays connected. In multi-app mode, the blue outline marks the input target.
- [Input and clipboard](guides/usage.en.md#input-and-remote-clipboard) support Pinyin, drafts and remote editing. Copy and paste in the app use the Mac clipboard. Previews are fetched on request.

## Commands

| Goal | Command |
| --- | --- |
| Manage the login service | `kitedock service start / status / restart / stop` |
| Check pairing, ports and windows | `kitedock status` |
| Rename the Mac | `kitedock device rename "Work Mac"` |
| Revoke the device and clear local credentials | `kitedock device logout` |
| Check for or install an npm stable release | `kitedock update --check` / `kitedock update` |

See [Client management](guides/usage.en.md#client-management) for offline logout, switching servers and service management.

## Relay deployment

### Deploy on a NAS

Use [LAN Compose](guides/lan.en.md) for a private network. For public access, follow the [Cloudflare Tunnel guide](guides/public.en.md#deploy-on-a-nas) to set up a domain, Microsoft sign-in and an allowlist.

### Deploy on a server

With a domain and a public host, use [Caddy](guides/public.en.md#deploy-on-a-server). See also [inviting users](guides/public.en.md#one-time-invitations) and [updates and rollback](guides/public.en.md#server-updates-with-github-actions).

## Security and revocation

Anyone who can operate a window may approve requests, access files or execute commands. The relay can access screen content and input. Only use a host you trust.

- **Remove from list** hides an offline device until it reconnects. **Unpair** revokes its credential and disconnects it.
- **Sign out** ends the current browser session. If an access password leaks, change it, restart the relay and revoke unfamiliar devices.
- Keep `~/.kitedock/device.json`, the database, environment files and pairing codes private. See [LAN access](guides/lan.en.md) and [public relay security](guides/public.en.md#security-and-revocation).

## Development and releases

Use Node.js 24 and run `npm ci && npm test`. Use `npm run pairing` for a LAN relay. The unauthenticated `npm start` development server is loopback-only. Keep it off public tunnels.

| Directory | Responsibility |
| --- | --- |
| [src/cli](src/cli) / [src/desktop](src/desktop) | Commands, pairing and updates / window discovery, capture and input |
| [src/relay](src/relay) / [src/shared](src/shared) | Sign-in, devices and WebSockets / shared validation |
| [public](public) / [docs](docs) | Browser console / bilingual website |
| [test](test) / [deploy](deploy) | Regression tests / deployment and rollback |

Pushing `main` builds test artifacts and an image. Tag `vX.Y.Z` to release the relay and matching CLI together, or `web-vX.Y.Z` to release only the web service. [Releases](https://github.com/GaryChangCN/kitedock/releases) · [Roadmap](https://kitedock.garychang.cn/en.html#todo)

## License

KiteDock source code is licensed under the [GNU Affero General Public License, version 3 only](LICENSE) (`AGPL-3.0-only`). Third-party names, trademarks, icons and application interfaces belong to their respective owners.
