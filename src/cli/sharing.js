import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unwatchFile,
  watchFile,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { credentials } from "./login.js";

const directory = join(homedir(), ".kitedock");

// Only the process that created a marker can stop its own WebSockets.
// Never signal a PID from disk: a crashed client's PID may have been reused.
export function listenForStop(stop, pairing) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32" && statSync(directory).mode & 0o077)
    throw Error("Restrict ~/.kitedock to its owner (chmod 700).");
  const file = join(
    directory,
    "share-" + process.pid + "-" + randomBytes(12).toString("hex"),
  );
  const profile = join(directory, "device.json");
  const options = { interval: 300, persistent: false };
  writeFileSync(file, "", { flag: "wx", mode: 0o600 });
  function checkPairing() {
    try {
      const current = credentials();
      if (current.key === pairing.key && current.server === pairing.server)
        return;
    } catch {
      // Removed or unreadable pairing: do not keep sharing with the old key.
    }
    stop();
  }
  function cleanup() {
    unwatchFile(file);
    if (pairing) unwatchFile(profile, checkPairing);
    process.off("exit", cleanup);
    rmSync(file, { force: true });
    rmSync(file + ".stop", { force: true });
  }
  process.once("exit", cleanup);
  watchFile(file, options, (stat) => {
    if (!stat.nlink) stop();
  });
  // Cover a stop request that arrived before watchFile's initial stat.
  if (!existsSync(file)) queueMicrotask(stop);
  if (pairing) {
    watchFile(profile, options, checkPairing);
    queueMicrotask(checkPairing);
  }
  return cleanup;
}

export function hasForegroundShare() {
  if (!existsSync(directory)) return false;
  return readdirSync(directory).some((name) => {
    const match = /^share-([1-9]\d{0,8})-[a-f0-9]{24}$/.exec(name);
    if (!match) return false;
    try {
      process.kill(Number(match[1]), 0);
      return true;
    } catch {
      return false;
    }
  });
}

export async function stopShares() {
  if (!existsSync(directory)) return 0;
  const pending = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const match = /^share-([1-9]\d{0,8})-[a-f0-9]{24}(\.stop)?$/.exec(
      entry.name,
    );
    if (!entry.isFile() || !match) continue;
    const file = join(directory, entry.name);
    try {
      process.kill(Number(match[1]), 0); // Existence check only, no signal.
    } catch (error) {
      if (error.code === "ESRCH") {
        rmSync(file, { force: true });
        continue;
      }
    }
    if (match[2]) {
      pending.push(file);
      continue;
    }
    try {
      renameSync(file, file + ".stop");
      pending.push(file + ".stop");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  // The foreground client removes the request after closing its connections.
  for (let i = 0; i < 60 && pending.some(existsSync); i++) await wait(50);
  return pending.some(existsSync) ? null : pending.length;
}
