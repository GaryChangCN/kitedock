#!/usr/bin/env node
import { parseArgs } from "node:util";
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { applications, legacyApps } from "./public/apps.js";
import { watchUpdates } from "./updates.js";
import { start } from "./client.js";
import { listenForStop, stopShares } from "./sharing.js";
import { createInterface } from "node:readline/promises";
import { devices } from "./devices.js";
import { localStatus, prepareApp } from "./launch.js";
import { login, logout, credentials, origin, rename } from "./login.js";

const { version } = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
);
const interactive = process.stdin.isTTY && process.stdout.isTTY;
async function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}
async function pair(v) {
  if (!v.server && interactive)
    v.server = await ask("KiteDock server (e.g. mirror.example.org): ");
  if (!v.server) throw Error();
  if (!v.server.includes("://")) v.server = "https://" + v.server;
  if (v.device === undefined && process.argv.length === 2 && interactive)
    v.device =
      (await ask("Device name (Enter for a random name): ")) || undefined;
  await login(v, interactive ? ask : undefined);
}
async function main() {
  const str = { type: "string" };
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      server: str,
      device: str,
      name: str,
      apps: str,
      "no-open": { type: "boolean" },
      local: { type: "boolean" },
      "key-file": str,
      "generate-key": { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  if (v.version) {
    console.log(version);
    return;
  }
  const [command, ...args] = positionals;
  if (v.help || (!interactive && process.argv.length === 2)) {
    console.log(`KiteDock
  kitedock                       Pair or select apps interactively
  kitedock login mirror.example.org [--name "Office Mac"] [--no-open]
  kitedock rename "Home Mac"     Rename this paired computer
  kitedock dsh                   Share DeepSeek Harness
  kitedock codex                 Share Codex
  kitedock opencode              Share OpenCode (macOS native, frames)
  kitedock antigravity           Share Antigravity desktop (macOS native, frames)
  kitedock all [--name "Home"]   Share DeepSeek Harness and Codex (legacy)
  kitedock start --apps opencode,antigravity   Share a custom selection
  kitedock stop                  Stop all your local shares, keep pairing
  kitedock status                Check pairing, local debugger ports and windows
  kitedock logout                Revoke this device and remove local credentials
  kitedock logout --local        Forget pairing offline (no server revocation)
  kitedock --version

Save your work first. Codex and DeepSeek Harness start automatically on macOS.
If local debugging is off, KiteDock quits and restarts the selected app.
Run in the foreground. Ctrl+C stops sharing without removing the device.
To switch servers, stop sharing and run login with the new domain.
Confirm the switch in a terminal. The old server keeps its device record.
Only share apps you own via a trusted HTTPS relay.
Also supported: login --server https://mirror.example.org, start --apps dsh,codex
Legacy static keys: --server URL --device ID --key-file PATH --apps dsh`);
    return;
  }
  if (v.local && command !== "logout") throw Error();
  if (v.name !== undefined) {
    if (
      (!["login", "start", "all"].includes(command) &&
        !applications.has(command)) ||
      v.device !== undefined ||
      v["key-file"]
    )
      throw Error();
    v.name = v.name.trim();
    if (command === "login") v.device = v.name;
  }
  if (command === "rename") {
    if (args.length !== 1 || Object.keys(v).length) throw Error();
    return rename(args[0].trim());
  }
  if (command === "login") {
    if (args.length > 1 || (args.length && v.server) || v.apps || v["key-file"])
      throw Error();
    return pair({ ...v, server: args[0] || v.server });
  }
  if (args.length) throw Error();
  if (command === "stop") {
    if (Object.keys(v).length) throw Error();
    const count = await stopShares();
    if (count === null) {
      console.error(
        "Stop not confirmed. Check the sharing terminal or press Ctrl+C there.",
      );
      process.exitCode = 1;
    } else {
      console.log(
        count
          ? "Stopped sharing. Pairing unchanged."
          : "No active shares found.",
      );
    }
    return;
  }
  if (command === "logout") {
    if (Object.keys(v).some((key) => key !== "local")) throw Error();
    return logout({ local: v.local });
  }
  if (command === "status") {
    try {
      const d = credentials();
      console.log("Saved pairing: " + d.label + " · " + d.server);
      console.log("Account ID: " + d.login);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      console.log("Not paired. Run kitedock login <server>.");
    }
    const [local] = devices;
    const lines = await Promise.all(
      local.apps.map(async (app) => {
        const status = app.native
          ? await local.resolve(app).then(
              () => "ready",
              () => "unavailable (check window and macOS permissions)",
            )
          : await localStatus(app);
        return app.label + " " + status;
      }),
    );
    console.log(lines.join("\n"));
    return;
  }
  if (command && command !== "start") {
    if (v.apps || (command !== "all" && !applications.has(command)))
      throw Error();
    v.apps = command === "all" ? legacyApps.join(",") : command;
  }
  let d;
  if (v["key-file"]) {
    const file = v["key-file"],
      id = v.device;
    if (!id || !/^[a-z0-9_-]{1,40}$/.test(id)) throw Error();
    if (v["generate-key"]) {
      const key = randomBytes(32).toString("base64url");
      writeFileSync(file, key + "\n", { flag: "wx", mode: 0o600 });
      console.log(
        "DEVICE_KEYS=" +
          id +
          ":" +
          createHash("sha256").update(key).digest("base64url"),
      );
      return;
    }
    if (process.platform !== "win32" && statSync(file).mode & 0o077)
      throw Error();
    const key = readFileSync(file, "utf8").trim();
    if (!/^[\w-]{43}$/.test(key)) throw Error();
    d = { id, key, label: id, server: origin(v.server) };
  } else {
    if (v.server || v.device || v["generate-key"]) throw Error();
    try {
      d = credentials();
    } catch (error) {
      if (error.code !== "ENOENT" || !interactive || command) throw error;
      await pair(v);
      if (process.exitCode) return;
      d = credentials();
    }
    if (d.provider !== "microsoft") {
      console.error(
        "This pairing predates Microsoft sign-in. Run kitedock logout and pair again.",
      );
      process.exitCode = 1;
      return;
    }
  }
  if (v.apps === undefined && interactive) {
    const choice = await ask(
      "Share  1) DeepSeek Harness  2) Codex  3) Both\n       4) OpenCode  5) Antigravity  6) All four  [1–6]: ",
    );
    if (!choice) return;
    v.apps = new Map([
      ["1", "dsh"],
      ["2", "codex"],
      ["3", legacyApps.join(",")],
      ["4", "opencode"],
      ["5", "antigravity"],
      ["6", [...applications.keys()].join(",")],
    ]).get(choice);
  }
  if (!v.apps) throw Error();
  const [local] = devices;
  const apps = [...new Set(v.apps.split(","))].map((name) =>
    local.apps.find((a) => a.id === name),
  );
  if (apps.some((a) => !a)) throw Error();
  if (v.name !== undefined && v.name !== d.label) {
    await rename(v.name);
    if (process.exitCode) return;
    d = credentials();
  }
  if (apps.some((app) => app.native)) {
    console.log(
      "Open one visible window per native app. macOS 14+, Xcode Command Line Tools, Screen Recording and Accessibility for this terminal are required.",
    );
  }
  let stopUpdates,
    stopSharing,
    stopped = false;
  const cleanup = listenForStop(stop, v["key-file"] ? undefined : d);
  function stop() {
    if (stopped) return;
    stopped = true;
    stopUpdates?.();
    stopSharing?.();
    cleanup();
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const prepared = await Promise.all(
    apps.map(async (app) => {
      if (app.native) return true;
      try {
        const host = await prepareApp(app);
        console.log(app.label + " ready (debugger " + host + ")");
        return true;
      } catch (error) {
        console.error(app.label + ": " + error.message);
        return false;
      }
    }),
  );
  if (stopped) return;
  if (!prepared.some(Boolean)) {
    stop();
    process.exitCode = 1;
    return;
  }
  console.log("Sharing " + d.label + " via " + d.server);
  stopUpdates = watchUpdates(version);
  stopSharing = start({
    url: "wss://" + new URL(d.server).host,
    id: d.id,
    key: d.key,
    apps,
    resolve: local.resolve,
  });
}
main().catch((error) => {
  if (error.code === "ENOENT") {
    console.error("No pairing or key file found. Run kitedock login <server>.");
    process.exitCode = 1;
    return;
  }
  console.error(
    "Check kitedock --help, your HTTPS server and ~/.kitedock/device.json. Run kitedock login first.",
  );
  process.exitCode = 1;
});
