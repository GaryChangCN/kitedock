#!/usr/bin/env node
import { parseArgs } from "node:util";
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { start } from "./client.js";
import { devices } from "./devices.js";

function main() {
  const str = { type: "string" };
  const { values: v } = parseArgs({
    options: {
      server: str,
      device: str,
      apps: str,
      "key-file": str,
      "generate-key": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (v.help || process.argv.length === 2) {
    console.log(`Agent Mirror
  agent-mirror --generate-key --device laptop --key-file laptop.key
  agent-mirror --server https://mirror.example.org --device laptop --key-file laptop.key --apps dsh,codex

Only enable apps you own and intend to share. Anyone admitted by this relay can control
the selected windows. Use a trusted relay and a different key on each computer.
Run in the foreground. Ctrl+C disconnects all sessions.`);
    return;
  }
  const id = v.device,
    file = v["key-file"];
  if (!id || !/^[a-z0-9_-]{1,40}$/.test(id) || !file) throw Error();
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
  const url = new URL(v.server);
  if (
    url.protocol !== "https:" ||
    ![url.origin, url.origin + "/"].includes(v.server)
  )
    throw Error();
  const [local] = devices;
  const apps = [...new Set(v.apps.split(","))].map((name) =>
    local.apps.find((a) => a.id === name),
  );
  if (apps.some((a) => !a)) throw Error();
  if (process.platform !== "win32" && statSync(file).mode & 0o077) {
    console.error("Restrict the key file to its owner (chmod 600).");
    process.exitCode = 1;
    return;
  }
  const key = readFileSync(file, "utf8").trim();
  if (!/^[\w-]{43}$/.test(key)) throw Error();
  console.log("Sharing as " + id + " at " + url.origin);
  const stop = start({
    url: "wss://" + url.host,
    id,
    key,
    apps,
    resolve: local.resolve,
  });
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
try {
  main();
} catch {
  console.error(
    "Check --help, device, key file and server. Existing keys are never overwritten.",
  );
  process.exitCode = 1;
}
