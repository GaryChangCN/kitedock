import { devices } from "../desktop/devices.js";
import { credentials } from "./login.js";
import { manager } from "./manager.js";
import { updateService } from "./updates.js";
import { start } from "./client.js";
import { watchFile, unwatchFile } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

export function runAgent(version) {
  let profile;
  try {
    profile = credentials();
  } catch {
    return;
  }
  if (!["microsoft", "pairing"].includes(profile.provider)) return;
  const file = join(homedir(), ".kitedock", "device.json");
  const { apps, resolve } = devices[0];
  let stopped = false;
  function shutdown() {
    if (stopped) return;
    stopped = true;
    unwatchFile(file);
    disconnect();
  }
  function check() {
    try {
      const now = credentials();
      if (
        now.server === profile.server &&
        now.key === profile.key &&
        now.id === profile.id
      )
        return;
    } catch {
      /* logout */
    }
    shutdown();
  }
  const disconnect = start({
    ...profile,
    apps,
    resolve,
    url: profile.server.replace(/^http/, "ws"),
    manager: manager({
      profile,
      version,
      resolve,
      update: () => updateService(version),
      restart: () => {
        // launchd restarts abnormal exits only. Revocation/logout exit cleanly.
        if (!stopped) {
          process.exitCode = 75;
          shutdown();
        }
      },
    }),
    onRevoke: shutdown,
  });
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  watchFile(file, { interval: 300, persistent: false }, check);
  check();
}
