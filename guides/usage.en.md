# Casting and client guide

[Back to README](../README.en.md) · [简体中文](usage.md)

## Manage apps in the browser

After pairing with a trusted relay, macOS starts a per-user LaunchAgent at login. You can close the pairing terminal. Keep the Mac awake and signed in. In pairing code mode everyone with the password can manage all paired computers. OAuth management is scoped to the owning account.

- In My devices choose the computer and an app, then start casting. Each app is independent. The agent remembers enabled apps for this pairing. Restarting the service checks existing windows without opening or quitting apps.
- If an update disabled local debugging (CDP), save work before confirming **Restart and enable debugging**. A normal start never quits an app. Stopping a cast leaves the window and any debugging port open.
- Checking for updates in the dashboard can install a newer stable CLI from npm and restart the service. The installation must be a global npm package. Keep another way to reach the computer when updating.
- If you upgraded from foreground sharing, end the old share and run `kitedock service start` once. Use `kitedock service status` to check the service and `kitedock service restart` to reload it.

## Apps and streams

All supported apps use the Chrome DevTools Protocol (CDP). Choose your Mac, app and stream in **My devices**.

| Mac app | Capture | Streams |
| --- | --- | --- |
| Codex | CDP | DOM and frames |
| DeepSeek Harness | CDP | DOM and frames |
| VS Code desktop | CDP | DOM or frames per window |

**Codex and DeepSeek Harness** use a local debugging port. The client connects to a ready port or launches the app. If debugging is off, save your work and confirm the restart in the dashboard. KiteDock then requests a normal quit and restarts the app on a random loopback port. Handle any save prompts on the Mac. KiteDock does not force a quit on timeout. Checking status or reloading the browser will not restart an app. If debugging is ready but the window is missing, open its main window.

**VS Code Stable** uses local CDP without Screen Recording or Accessibility permissions. Update the relay first, then the CLI. Save all projects before enabling debugging. Sharing applies to all current and future workbench windows. Restarting the app affects every window.

Pick a project by name, or by window number when the name is unavailable. Each window has its own tab, connection and zoom preference. Select it again after closing and reopening it. DOM mode supports Monaco input. Terminal selections and edits inside extension webviews can be hard to confirm. Switch to frames if needed. Use the Mac for native menus and dialogs.

<details>
<summary>Stream details, quality and limitations</summary>

- **DOM** rebuilds a script-free document, then sends changes. The viewer previews hover and vertical scrolling locally and corrects them from the Mac. Larger updates can be compressed. Images travel in chunks so input stays responsive. External assets, native dialogs and some selections may be incomplete.
- Canvas, iframe, webview, embed and object previews use local WebP snapshots of up to six visible regions. The client checks one region about every 300 ms during activity, backs off on static views and speeds up after input. Text in these snapshots cannot be selected directly. Protected content, separate windows and native views may be missing.
- Loaded images can include off-screen content. The client encodes static WebP and deduplicates images within a connection. Cache limits are 256 entries or 16 MiB, with a maximum edge of 2,048 pixels and 2 MiB per encoded image. Disconnecting or changing streams clears the cache. Try frames for animation and CSS backgrounds.
- **Frames** reproduce the app's rendered pixels. Choose Balanced (WebP), Fast (lower resolution and quality) or Lossless (PNG) under the magnifier. The client falls back to PNG if WebP is unavailable. Newer clients can keep four frames in flight and prioritize the latest frame under congestion. Check your network provider's [traffic limits](https://developers.cloudflare.com/fundamentals/reference/policies-compliances/delivering-videos-with-cloudflare/) before sustained high-volume use.

</details>

## Browser controls

On an HTTP LAN, the browser may block writing to the local clipboard. Select the preview and copy manually, or insert it into the input draft.

### Window size and app zoom

Open the magnifier menu and choose the native size, fit to this device, a preset, or custom dimensions. Fit follows the available viewport when you resize the PWA or rotate a phone. Enter dimensions in CSS pixels. The minimum is 320 × 240, with a maximum of 3840 per side and 3840 × 2160 pixels total. Zooming out can exceed the rendering limit. Reset app zoom if needed.

CDP changes the layout inside the app. You may see the content reflow on the Mac while its native window bounds stay unchanged. Apps may enforce their own minimum width. App zoom controls content size. Local display controls how the stream fits in the browser. DOM and frame streams share preferences per account, device and app window. Disconnecting clears the CDP override. Reconnecting restores your preferences. Older CLIs support local scaling only for canvas resizing.

### Multi-app infinite canvas

Click the four-way arrow for a single window. Enable Move to drag the canvas and zoom with the wheel. Disable it to interact with the app. You can also middle-drag, hold Ctrl or Command while scrolling, or pan and pinch with two fingers. Click the percentage to fit and center. Click × to exit. Canvas zoom is local.

With two or more tabs, choose Multi-app to display DOM and frame streams together. Version 0.16.0 and later preserve each window’s aspect ratio. The first click on an inactive window selects it. The blue outline marks the only window receiving input. Tabs can also select a window. Extra connections use more bandwidth and processing power. Exiting multi-app mode keeps only the active connection.

- Drag a title bar to move a window. Hold Alt or Option to bypass edge snapping. Double-click the title bar to focus and again to return.
- Drag an edge or corner to resize. Releasing applies the new virtual dimensions. Hold Shift to scale locally and preserve proportions. Auto arrange restores the grid and keeps the virtual sizes.
- The browser remembers window positions, sizes, pan and zoom per account. After a reload, select the last active tab to resume a multi-app session. Leaving multi-app mode keeps your layout for the next time you enable it.

The device list refreshes every 5 seconds while visible. The service probes apps every 15 seconds. Use **+** to add a tab or click the stream name to change modes. Each tab represents one app on one Mac. By default only the active tab connects. Tab order, device IDs, app names and modes are stored per account in localStorage. Click a saved tab to reconnect. Disconnect keeps the tab, while × removes it. Only one viewer controls an app at a time. Explicit takeover disconnects the previous viewer.

<details>
<summary>Single-window example with a Codex conversation and file changes</summary>

[![Single Codex window with demo content](../docs/assets/readme.png)](https://kitedock.garychang.cn/en.html#tour)

</details>

### Input and remote clipboard

Both streams support input methods such as Pinyin. Only committed text is sent. On mobile, tap a recognized DOM editor to open the keyboard. For frames or unrecognized editors, tap the destination first, then use the toolbar keyboard to compose a draft. Inserting text and pressing Enter are separate actions.

While working in the remote window, use Command or Ctrl with A, C, X, V and Z to select all, copy, cut, paste and undo. Use Command+Shift+Z, Ctrl+Shift+Z or Ctrl+Y to redo. These operations use the Mac clipboard. The visible draft editor keeps local shortcuts.

DOM mode displays the caret and selection for text areas, text, search, phone and URL fields, and rich editors. Long-press to select a word and drag to extend it. The toolbar shows the target and selection length. Read-only text can be copied. Password fields hide selections and disable copying and cutting. Recheck the destination if focus or the selection changes.

Previewing the most recent clipboard text explicitly transfers up to 32,768 UTF-16 code units to the viewer. Copy it locally or insert it into a draft. Closing the panel clears the preview. Other apps may have placed sensitive information on the clipboard.

Basic clipboard support requires 0.13.0 or later on both ends. Selection checks and insertion receipts require 0.15.0 or later. An unchanged draft clears after a confirmed DOM insertion. Frames, older clients and missing receipts leave the draft intact. Check the destination before retrying. KiteDock does not resend it automatically.

### Menus, zoom and reconnects

Right-clicks reach the remote app. In-page menus can appear in the stream. Separate macOS menus may only appear on the Mac.

The magnifier controls remote app zoom from 67% to 200% where supported. The browser remembers confirmed zoom levels per account, device and app across DOM and frame streams. Disconnecting restores the original layout on the Mac. Reconnecting reapplies the saved zoom. Click the percentage to reset to 100% and clear that preference. The browser can fit the image or use its original size. Refreshing a stream keeps other tabs, sign-in and unsent drafts. Sent input is never replayed.

Hidden tabs pause supported DOM connections for up to 90 seconds. Input resumes after synchronization. Expired or invalid sessions resync fully. Frame streams and older clients reconnect when visible again. A manual stop stays stopped.

Use the moon or sun to change the viewer theme independently of the Mac. The avatar opens account and device management. The toolbar reports round-trip time through the relay every five seconds, excluding rendering. Large DOM snapshots arrive in chunks with progress receipts and a maximum wait of 90 seconds. Keep callback URLs private when reporting sign-in errors.

## Client management

### Sign in and pair

For pairing code mode, follow the [password and pairing code guide](lan.en.md). The Microsoft steps below apply to OAuth mode.

Verify web sign-in first. The Add computer guide supplies commands for your relay. Existing offline computers can skip pairing. Adding another Mac to the same account needs no allowlist change.

Enter the one-time code from the terminal on the indicated Microsoft page for [personal](https://www.microsoft.com/link) or [organization](https://microsoft.com/devicelogin) accounts. Check the application owner and account, and only approve requests you initiated. Never send anyone the code. Use `--no-open` to open the browser manually.

The relay verifies the token signature, issuer, audience, expiry and tenant. Ownership uses the tenant and Microsoft [object ID](https://learn.microsoft.com/entra/identity-platform/id-token-claims-reference). Device credentials are local to `~/.kitedock/device.json`. Do not copy this file between machines. Each local user pairs to one relay at a time.

Run `kitedock device rename "Work Mac"`. Names must be unique within an account and use 1–40 Chinese characters, letters, digits, spaces, periods, underscores or hyphens. Renaming preserves pairing and live connections. Omitting the initial name generates an alias.

When migrating from 0.3.x, back up the volume and unpair with the old client first. Migrate both ends to the Microsoft-based 0.4.x series before continuing. Previous GitHub sign-ins and device credentials do not migrate automatically.

### Stop casting and switch servers

| Command | Effect |
| --- | --- |
| `kitedock service stop` | Stop the service and disable automatic startup. Pairing is preserved. |
| `kitedock device status` | Show the paired server, device name and account ID. |
| `kitedock status` | Show pairing, service status, debugger ports and windows. |
| `kitedock device logout` | Revoke pairing and remove local credentials. |
| `kitedock device logout --local` | Clear the local pairing if the old server is offline. Revoke the old record when available. |
| `kitedock device login new.example.org` | Replace the local pairing only after sign-in succeeds. The old server retains its record. |

Changing or clearing the pairing stops shares that use the previous credentials. Start sharing again after switching.

### Update the CLI

Pairing code sessions skip background update checks. Run `kitedock update --check` to check for a stable release manually.

From 0.14.0, run `kitedock update --check` to check or `kitedock update` to install the latest stable version. For earlier versions first run `npm install -g kitedock@latest --registry=https://registry.npmjs.org`. Updating preserves pairing and running shares. Run `kitedock service restart` after a manual CLI update. Arrange a backup connection before stopping your only remote link.
