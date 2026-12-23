import { setTimeout as wait } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { credentials } from "./login.js";

const label = "org.kitedock.agent";
const entry = fileURLToPath(new URL("../../cli.js", import.meta.url));
const xml = (s) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
export function servicePlist(home, node, cli) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>
<string>${xml(node)}</string><string>${xml(cli)}</string>
<string>service</string><string>run</string>
</array>
<key>WorkingDirectory</key><string>${xml(join(home, ".kitedock"))}</string>
<key>EnvironmentVariables</key><dict>
<key>HOME</key><string>${xml(home)}</string>
<key>PATH</key><string>${xml(dirname(node))}:/usr/bin:/bin:/usr/sbin:/sbin</string>
</dict>
<key>LimitLoadToSessionType</key><string>Aqua</string>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>5</integer>
<key>Umask</key><integer>63</integer>
</dict></plist>\n`;
}

export function service({
  home = homedir(),
  run = execFileSync,
  platform = process.platform,
  uid = process.getuid?.(),
  systemHome = userInfo().homedir,
  profile = credentials,
  node = process.execPath,
  cli = entry,
} = {}) {
  const path = join(home, "Library/LaunchAgents", label + ".plist");
  const domain = "gui/" + uid,
    target = domain + "/" + label;
  const supported = platform === "darwin" && home === systemHome && uid !== 0;
  const ctl = (...args) =>
    run("/bin/launchctl", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15000,
    });
  function loaded() {
    if (!supported) return false;
    try {
      ctl("print", target);
      return true;
    } catch {
      return false;
    }
  }
  function status() {
    if (!supported || !existsSync(path)) return "not installed";
    try {
      return /state = running/.test(ctl("print", target))
        ? "running"
        : "stopped";
    } catch {
      return "stopped";
    }
  }
  function stop() {
    if (!supported) return;
    if (loaded()) ctl("bootout", target);
    rmSync(path, { force: true });
  }
  async function start() {
    if (!supported) throw Error("Use a signed-in macOS desktop account.");
    const d = profile();
    if (!["microsoft", "pairing"].includes(d.provider))
      throw Error("Pair again.");
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = path + "." + randomUUID();
    writeFileSync(tmp, servicePlist(home, node, cli), {
      flag: "wx",
      mode: 0o600,
    });
    renameSync(tmp, path);
    if (loaded()) ctl("bootout", target);
    // bootout can return before the GUI domain releases the previous
    // label. Retry only the transient bootstrap failure, never boot out
    // a second time or recreate a plist removed by a concurrent logout.
    for (let attempt = 0; ; attempt++) {
      try {
        ctl("bootstrap", domain, path);
        return;
      } catch (error) {
        if (attempt >= 5 || error.status !== 5 || !existsSync(path))
          throw error;
        await wait(100 * 2 ** attempt);
      }
    }
  }
  return {
    status,
    stop,
    start,
    installed: () => supported && existsSync(path),
  };
}
