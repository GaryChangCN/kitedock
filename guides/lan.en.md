# LAN deployment

[Back to README](../README.en.md) · [简体中文](lan.md)

Use a trusted network shared by the Mac and your browser. Run the relay on that Mac or an always-on NAS. You need no domain, OAuth app, tunnel or public endpoint.

> **The password controls access.** Default HTTP and WS connections are unencrypted. Anyone able to observe or alter network traffic could obtain credentials, screen content or input. Restrict access to a trusted, isolated network and never forward this port to the internet. Everyone with the password has access to every paired device. Use a [public relay](public.en.md) for remote access or separate accounts.

## Option 1 · Start on a Mac

Use Node.js 24 or a runtime supporting [Node SQLite](https://nodejs.org/api/sqlite.html) without flags, including Node.js 22.13+. The LAN feature is on main and is not in npm 0.15.0. To avoid replacing a global CLI, run from source.

```sh
git clone https://github.com/GaryChangCN/kitedock.git
cd kitedock
npm ci
npm run lan
```

Keep this terminal open. The relay selects a private IPv4 address when there is only one and defaults to port 8080. It prints its URL and a generated password. If there are multiple interfaces, a VPN or a port conflict, specify an address assigned to the relay host.

```sh
LAN_IP=192.168.1.20 LAN_PORT=9080 npm run lan
```

With a LAN-capable CLI installed, use `kitedock relay lan` or `kitedock relay lan 192.168.1.20`. Press Ctrl+C to stop the relay. Pairings persist in `~/.kitedock/lan.sqlite`. To keep the same password across restarts, set a unique 12–128 character `KITEDOCK_LAN_PASSWORD` in a private environment. Otherwise a new password is generated at startup.

## Docker Compose

On a NAS or Linux host, use Docker Compose v2 and a complete checkout. Reserve a stable private IP reachable by the Mac and browser. From the repository root, replace the sample IP with the host's address. If the file already exists, edit it privately.

```sh
umask 077
test -e .env.lan || printf 'LAN_IP=192.168.1.20\nLAN_PORT=8080\nKITEDOCK_LAN_PASSWORD=%s\n' "$(openssl rand -hex 20)" > .env.lan
docker compose --env-file .env.lan -f compose.lan.yaml config --quiet
docker compose --env-file .env.lan -f compose.lan.yaml up -d --build
docker compose --env-file .env.lan -f compose.lan.yaml ps
```

Read the password from `.env.lan` in a private editor. [LAN Compose](../compose.lan.yaml) publishes on the chosen IP and uses a separate project and volume. Run `up -d` again after rotating the password, or `up -d --build` after updating the code. Use `down` to stop while retaining data. Keep configuration output out of public logs.

## Pair and cast

1. On the Mac, open a second terminal in the checkout with dependencies installed. Replace the sample URL with the exact address including `http://` and port. If you installed the matching CLI, replace `node cli.js` with `kitedock`.

   ```sh
   node cli.js device login http://192.168.1.20:8080 --name "Home Mac"
   ```

2. Enter the relay password and the eight-digit terminal code at `/pair`. A signed-in browser only needs the code. It is valid once for five minutes. Use `--no-open` to open the URL manually on your phone. Only confirm requests you initiated.
3. Wait for `Paired` in the terminal. Save your work, then run `node cli.js control codex dsh`. Use one name to cast just one app. Keep the relay and casting processes running and the Mac awake.
4. Open the same relay URL on the phone. Sign in with the relay password and select the device and app. Next time, start at step 3. A relay restart ends browser sessions and retains paired devices.

One pairing is stored per OS user in `~/.kitedock/device.json`. **Switching from a public relay stops shares using the old pairing.** Arrange another way to reach the Mac before switching. Starting a LAN relay alone leaves the pairing untouched.

## Troubleshooting

- If the site does not open, check the Wi-Fi network, client isolation, firewall and listening address. On a phone, `127.0.0.1` means the phone itself. Use the relay's private IPv4 address. Wildcards and hostnames are unsupported.
- Verify the current password. After too many attempts, wait a minute. Start login again if the code expired. For duplicate names, rename the device or revoke the previous pairing.
- If the Mac appears offline, check the sharing process. Re-pair after an IP change. A DHCP reservation can prevent this.
- HTTP pages may be unable to [write to the local clipboard](https://developer.mozilla.org/en-US/docs/Web/API/Clipboard/writeText). Select the preview and copy manually, or insert it into the draft. Copying and pasting within the Mac app remains available.
- To end all browser sessions, change the password and restart the relay. Revoke a paired Mac in device management to prevent it from reconnecting.
