import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { applications } from "../../public/apps.js";
import { appStatus, activate } from "../desktop/launch.js";
import { validAction, confirmedAction } from "../shared/management.js";

// The remembered selection belongs to one pairing. Re-pairing never
// inherits the last owner's app grants, even on the same relay.
export function selection(profile, directory = join(homedir(), ".kitedock")) {
  const file = join(directory, "sharing.json");
  const { server, id } = profile;
  let enabled = new Set();
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    if (saved.id === id && saved.server === server && Array.isArray(saved.apps))
      enabled = new Set(saved.apps.filter((app) => applications.has(app)));
  } catch {
    /* First use or corrupt state: share nothing. */
  }
  return {
    has: (app) => enabled.has(app),
    set(app, value) {
      const next = new Set(enabled);
      if (value) next.add(app);
      else next.delete(app);
      const tmp = file + "." + randomUUID();
      writeFileSync(tmp, JSON.stringify({ server, id, apps: [...next] }), {
        flag: "wx",
        mode: 0o600,
      });
      renameSync(tmp, file);
      enabled = next;
    },
  };
}

export function manager({
  profile,
  version,
  update,
  restart,
  inspect = appStatus,
  launch = activate,
  grants = selection(profile),
}) {
  let busy = false;
  return {
    version,
    restart,
    enabled: grants.has,
    async status(app) {
      const enabled = grants.has(app.id);
      const state = await inspect(app).catch(() => "unknown");
      return {
        id: app.id,
        state,
        enabled,
        online: enabled && state === "ready",
        version,
      };
    },
    async run({ app, action, confirmed }, target, active) {
      if (
        !validAction(app, action) ||
        (confirmedAction(action) && confirmed !== true)
      )
        return "unavailable";
      if (busy) return "busy";
      busy = true;
      try {
        if (!active()) return "unavailable";
        if (app === "service") {
          if (action === "restart") return "restarting";
          return await update().catch(() => "updateFailed");
        }
        if (!target || target.id !== app) return "unavailable";
        if (action !== "stop") {
          const result = await launch(target, action, { active });
          if (result !== "ok") return result;
        }
        if (!active()) return "unavailable";
        grants.set(app, action !== "stop");
        return "ok";
      } catch {
        return "failed";
      } finally {
        busy = false;
      }
    },
  };
}
