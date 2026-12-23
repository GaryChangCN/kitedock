import { service } from "./service.js";
import { parseArgs } from "node:util";
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { applications, legacyApps } from "../../public/apps.js";
import { updateCLI, watchUpdates } from "./updates.js";
import { start } from "./client.js";
import { listenForStop, stopShares, hasForegroundShare } from "./sharing.js";
import { createInterface } from "node:readline/promises";
import { devices } from "../desktop/devices.js";
import { localStatus, prepareApp } from "../desktop/launch.js";
import { login, logout, credentials, origin, rename } from "./login.js";

const { version } = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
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
  if (process.platform === "darwin")
    console.log(
      "After pairing, a macOS login service lets the dashboard launch, restart and share supported apps, and update KiteDock. Only pair with a trusted relay.",
    );
  const paired = await login(v, interactive ? ask : undefined);
  if (paired && process.platform === "darwin") return startService();
}
const agent = service();
async function startService() {
  try {
    await agent.start();
    console.log(
      "Background service installed. Open My devices on the relay to manage apps. You can close this terminal.",
    );
  } catch {
    console.error(
      "Could not start the macOS login service. Check your desktop session, pairing and Login Items, then run kitedock service start.",
    );
    process.exitCode = 1;
  }
}
const help = {
  device: `Device pairing
  kitedock device login <server> [--name "Office Mac"] [--no-open]
  LAN example: kitedock device login http://192.168.1.20:8080
  kitedock device rename "Home Mac"
  kitedock device status          Show the saved pairing
  kitedock device logout          Revoke the device and forget pairing
  kitedock device logout --local  Forget locally without server revocation

To switch servers, stop sharing and log in to the new domain.
Confirm the switch in a terminal. The old server keeps its device record.`,
  relay: `Pairing code relay
  kitedock relay pairing [private-ip]  Start password and code pairing
  kitedock relay lan [private-ip]      Shortcut for the same LAN listener
  LAN_PORT defaults to 8080. Set KITEDOCK_ACCESS_PASSWORD or use the generated password.
  HTTP is unencrypted. Use only on a trusted private network.
  Set PAIRING_ORIGIN to the HTTPS origin for a local reverse proxy.`,
  service: `macOS background service
  kitedock service start          Install and start after pairing
  kitedock service restart        Reload using this CLI
  kitedock service status         Check the macOS login service
  kitedock service stop           Stop and disable start at login

New macOS logins start the service automatically. Manage apps in My devices.
Stop the service before using foreground control commands.`,
  control: `Remote control
  kitedock control <app> [app ...] [--name "Home Mac"]
  kitedock control codex dsh      Share two apps together
  kitedock control status         Check local debugger ports and windows
  kitedock control stop           Stop foreground shares and disable the service, keeping pairing

Applications
${[...applications].map(([id, app]) => "  kitedock control " + id.padEnd(15) + app.label + (app.native ? " (native, frames)" : "")).join("\n")}

Save your work first. Codex and DeepSeek Harness start automatically on macOS.
If local debugging is off, KiteDock quits and restarts the selected app.
Run in the foreground. Ctrl+C stops sharing without removing the device.
Use HTTPS outside a trusted private LAN. LAN HTTP is unencrypted.`,
  update: `CLI updates
  kitedock update                 Install the latest stable CLI globally via npm
  kitedock update --check         Check without installing`,
};
function usage(group) {
  if (Object.hasOwn(help, group)) return console.log(help[group]);
  console.log(`KiteDock ${version}
  kitedock                        Pair or select apps interactively
  kitedock status                 Show pairing and application status
  kitedock --version              Show the installed version

${help.device}

${help.service}

${help.control}

${help.relay}

${help.update}

Existing shortcuts still work. The legacy "all" scope only shares Codex and DeepSeek Harness.
Legacy static keys: --server URL --device ID --key-file PATH --apps dsh`);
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
      check: { type: "boolean" },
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
  let [command, ...args] = positionals;
  const group = command;
  if (v.help || (!interactive && process.argv.length === 2))
    return usage(group);
  if (command === "service") {
    const [action] = args;
    if (!args.length && !Object.keys(v).length) return usage(group);
    if (
      args.length !== 1 ||
      Object.keys(v).length ||
      !["start", "stop", "restart", "status", "run"].includes(action)
    ) {
      process.exitCode = 1;
      return usage(group);
    }
    if (action === "status")
      return console.log("Background service: " + agent.status());
    if (action === "run") {
      if (!agent.installed() || process.ppid !== 1) throw Error();
      const { runAgent } = await import("./agent.js");
      return runAgent(version);
    }
    if (action === "stop") {
      agent.stop();
      return console.log("Background service disabled. Pairing unchanged.");
    }
    if (action === "start" && agent.status() === "running")
      return console.log("Background service already running.");
    if (hasForegroundShare()) {
      console.error(
        "A foreground share is active. Arrange backup access, stop sharing with Ctrl+C, then run kitedock service start.",
      );
      process.exitCode = 1;
      return;
    }
    return startService();
  }
  if (command === "relay") {
    if (!args.length && !Object.keys(v).length) return usage(group);
    if (
      !["pairing", "lan"].includes(args[0]) ||
      args.length > 2 ||
      Object.keys(v).length
    ) {
      process.exitCode = 1;
      return usage(group);
    }
    try {
      const { startPairing } = await import("../relay/start-pairing.js");
      startPairing(args[1]);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
    return;
  }
  if (command === "update") {
    if (args.length || Object.keys(v).some((key) => key !== "check")) {
      process.exitCode = 1;
      return usage(group);
    }
    try {
      await updateCLI(version, { checkOnly: v.check });
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
    return;
  }
  if (v.check) throw Error();
  // Normalize both generations of the CLI before any app or device operation.
  if (group === "device" || group === "control") {
    if (!args.length && !Object.keys(v).length) return usage(group);
    if (group === "device") {
      command = args.shift();
      if (!["login", "rename", "status", "logout"].includes(command)) {
        process.exitCode = 1;
        return usage(group);
      }
    } else if (["stop", "status"].includes(args[0])) {
      command = args.shift();
    } else {
      command = "start";
      if (args.length) {
        const targets =
          args.length === 1 && args[0] === "all" ? legacyApps : args;
        if (
          v.apps !== undefined ||
          targets.some((id) => !applications.has(id))
        ) {
          process.exitCode = 1;
          return usage(group);
        }
        v.apps = targets.join(",");
        args = [];
      } else if (!v.apps) {
        process.exitCode = 1;
        return usage(group);
      }
    }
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
    const background = agent.installed();
    if (background) agent.stop();
    const count = await stopShares();
    if (count === null) {
      console.error(
        "Stop not confirmed. Check the sharing terminal or press Ctrl+C there.",
      );
      process.exitCode = 1;
    } else {
      console.log(
        count || background
          ? "Stopped sharing. Pairing unchanged."
          : "No active shares found.",
      );
    }
    return;
  }
  if (command === "logout") {
    if (Object.keys(v).some((key) => key !== "local")) throw Error();
    await logout({ local: v.local });
    if (!process.exitCode && agent.installed()) agent.stop();
    return;
  }
  if (command === "status") {
    if (Object.keys(v).length) throw Error();
    if (group !== "control") {
      try {
        const d = credentials();
        console.log("Saved pairing: " + d.label + " · " + d.server);
        console.log(
          d.provider === "pairing"
            ? "Sign-in: pairing code"
            : "Account ID: " + d.login,
        );
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        console.log("Not paired. Run kitedock device login <server>.");
      }
    }
    if (group !== "control" && process.platform === "darwin")
      console.log("Background service: " + agent.status());
    if (group === "device") return;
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
      if (process.exitCode || process.platform === "darwin") return;
      d = credentials();
    }
    if (d.provider !== "microsoft" && d.provider !== "pairing") {
      console.error(
        "This pairing predates Microsoft sign-in. Run kitedock device logout and pair again.",
      );
      process.exitCode = 1;
      return;
    }
  }
  if (!v["key-file"] && agent.installed()) {
    if (agent.status() === "running")
      console.log("Manage applications at " + d.server + "/devices.html");
    else
      console.log(
        "The login service is inactive. Run kitedock service restart.",
      );
    if (v.apps) {
      console.error("For foreground control, run kitedock service stop first.");
      process.exitCode = 1;
    }
    return;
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
  if (d.provider !== "pairing") stopUpdates = watchUpdates(version);
  stopSharing = start({
    url: d.server.replace(/^http/, "ws"),
    id: d.id,
    key: d.key,
    apps,
    resolve: local.resolve,
  });
}
main().catch((error) => {
  if (error.code === "ENOENT") {
    console.error(
      "No pairing or key file found. Run kitedock device login <server>.",
    );
    process.exitCode = 1;
    return;
  }
  console.error(
    "Check kitedock --help, your server and ~/.kitedock/device.json. Run kitedock device login first.",
  );
  process.exitCode = 1;
});
