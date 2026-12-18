#!/usr/bin/env node
import { parseArgs } from "node:util";
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { start } from "./client.js";
import { devices } from "./devices.js";
import { login, logout, credentials, origin } from "./login.js";

async function main() {
  const str = { type: "string" };
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      server: str,
      device: str,
      apps: str,
      "no-open": { type: "boolean" },
      "key-file": str,
      "generate-key": { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  if (v.version) {
    const metadata = readFileSync(
      new URL("./package.json", import.meta.url),
      "utf8",
    );
    console.log(JSON.parse(metadata).version);
    return;
  }
  const [command] = positionals;
  if (v.help || process.argv.length === 2) {
    console.log(`KiteDock
  kitedock login --server https://mirror.example.org [--device laptop] [--no-open]
  kitedock status
  kitedock start --apps dsh,codex
  kitedock logout
  kitedock --version

Use the one-time code to sign in with Microsoft. Each OS user can pair one server at a
time. Only share apps you own and intend to control via a trusted relay.
Run in the foreground. Ctrl+C stops sharing without removing the device.
Legacy static keys: --server URL --device ID --key-file PATH --apps dsh`);
    return;
  }
  if (positionals.length > 1) throw Error();
  if (command === "login") return login(v);
  if (command === "logout") return logout();
  if (command === "status") {
    const d = credentials();
    console.log(
      "Saved pairing: " + d.label + " · " + d.login + " · " + d.server,
    );
    return;
  }
  if (command && command !== "start") throw Error();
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
    if (v.server || v.device || v["generate-key"] || command !== "start")
      throw Error();
    d = credentials();
    if (d.provider !== "microsoft") {
      console.error(
        "This pairing predates Microsoft sign-in. Run kitedock logout and pair again.",
      );
      process.exitCode = 1;
      return;
    }
  }
  const [local] = devices;
  const apps = [...new Set(v.apps.split(","))].map((name) =>
    local.apps.find((a) => a.id === name),
  );
  if (apps.some((a) => !a)) throw Error();
  console.log(
    "Sharing " +
      d.label +
      (d.login ? " for " + d.login : "") +
      " via " +
      d.server,
  );
  const stop = start({
    url: "wss://" + new URL(d.server).host,
    id: d.id,
    key: d.key,
    apps,
    resolve: local.resolve,
  });
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
main().catch(() => {
  console.error(
    "Check kitedock --help, your HTTPS server and ~/.kitedock/device.json. Run kitedock login first.",
  );
  process.exitCode = 1;
});
