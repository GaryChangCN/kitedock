import { service } from "./service.js";
import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { updateCLI } from "./updates.js";
import { createInterface } from "node:readline/promises";
import { devices } from "../desktop/devices.js";
import { localStatus } from "../desktop/launch.js";
import { login, logout, credentials, rename } from "./login.js";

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

New macOS logins start the service automatically. Start and stop casting in My devices.`,
  update: `CLI updates
  kitedock update                 Install the latest stable CLI globally via npm
  kitedock update --check         Check without installing`,
};
function usage(group) {
  if (Object.hasOwn(help, group)) return console.log(help[group]);
  console.log(`KiteDock ${version}
  kitedock                        Pair or show the dashboard address
  kitedock status                 Show pairing and application status
  kitedock --version              Show the installed version

${help.device}

${help.service}

${help.relay}

${help.update}`);
}

async function main() {
  const str = { type: "string" };
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      server: str,
      device: str,
      name: str,
      "no-open": { type: "boolean" },
      local: { type: "boolean" },
      check: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  let [command, ...args] = positionals;
  const group = command;
  if (
    command &&
    !Object.hasOwn(help, command) &&
    !["login", "logout", "rename", "status"].includes(command)
  ) {
    console.error(
      "Unknown command. To manage casting, open My devices on your relay.",
    );
    process.exitCode = 1;
    return usage();
  }
  if (v.version) return console.log(version);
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
  if (group === "device") {
    if (!args.length && !Object.keys(v).length) return usage(group);
    command = args.shift();
    if (!["login", "rename", "status", "logout"].includes(command)) {
      process.exitCode = 1;
      return usage(group);
    }
  }
  if (v.local && command !== "logout") throw Error();
  if (v.name !== undefined) {
    if ((command && command !== "login") || v.device !== undefined)
      throw Error();
    v.device = v.name.trim();
  }
  if (command === "rename") {
    if (args.length !== 1 || Object.keys(v).length) throw Error();
    return rename(args[0].trim());
  }
  if (command === "login") {
    if (args.length > 1 || (args.length && v.server)) throw Error();
    return pair({ ...v, server: args[0] || v.server });
  }
  if (args.length) throw Error();
  if (command === "logout") {
    if (Object.keys(v).some((key) => key !== "local")) throw Error();
    await logout({ local: v.local });
    if (!process.exitCode && agent.installed()) agent.stop();
    return;
  }
  if (command === "status") {
    if (Object.keys(v).length) throw Error();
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
    if (process.platform === "darwin")
      console.log("Background service: " + agent.status());
    if (group === "device") return;
    const lines = await Promise.all(
      devices[0].apps.map(
        async (app) => app.label + " " + (await localStatus(app)),
      ),
    );
    console.log(lines.join("\n"));
    return;
  }
  if (!interactive || command || v.server) throw Error();
  let d;
  try {
    d = credentials();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return pair(v);
  }
  if (d.provider !== "microsoft" && d.provider !== "pairing") {
    console.error(
      "This pairing predates Microsoft sign-in. Run kitedock device logout and pair again.",
    );
    process.exitCode = 1;
    return;
  }
  console.log("Manage applications at " + d.server + "/devices.html");
  if (!agent.installed())
    console.log(
      "Run kitedock service start on the paired Mac to enable web management.",
    );
  else if (agent.status() !== "running")
    console.log("The login service is inactive. Run kitedock service restart.");
}
main().catch((error) => {
  if (error.code?.startsWith("ERR_PARSE_ARGS_")) {
    console.error("Invalid options. See kitedock --help. Manage casting in My devices.");
    process.exitCode = 1;
    return;
  }
  if (error.code === "ENOENT") {
    console.error("No pairing found. Run kitedock device login <server>.");
    process.exitCode = 1;
    return;
  }
  console.error(
    "Check kitedock --help, your server and ~/.kitedock/device.json. Run kitedock device login first.",
  );
  process.exitCode = 1;
});
