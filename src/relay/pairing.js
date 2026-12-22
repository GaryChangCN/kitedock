import { validLabel } from "../shared/label.js";
import { DatabaseSync } from "node:sqlite";
import { randomBytes, randomInt } from "node:crypto";
import { digest, random, granted } from "./auth.js";

import { deviceProvider } from "./microsoft.js";

// The CLI holds a random request handle. The Microsoft device code stays here.
// Only a hash of each long-lived, device-specific credential goes to disk.
export function pairing(
  config,
  provider = config.pairing ? { now: Date.now } : deviceProvider,
) {
  const db = new DatabaseSync(config.database);
  db.exec(`CREATE TABLE IF NOT EXISTS devices(
    id TEXT PRIMARY KEY, label TEXT NOT NULL, account TEXT NOT NULL,
    owner TEXT NOT NULL, credential TEXT NOT NULL UNIQUE,
    UNIQUE(account,label)
  ) STRICT`);
  // Keep the credential and unique label while a device is off the picker.
  db.exec(`CREATE TABLE IF NOT EXISTS hidden_devices(
    id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE
  ) STRICT`);
  const hide = db.prepare("INSERT OR IGNORE INTO hidden_devices(id) VALUES(?)");
  const restore = db.prepare("DELETE FROM hidden_devices WHERE id=?");
  const find = db.prepare("SELECT * FROM devices WHERE id=?");
  const list = db.prepare(
    `SELECT d.id,d.label,h.id IS NOT NULL AS hidden
     FROM devices d LEFT JOIN hidden_devices h ON h.id=d.id
     WHERE d.account=? AND d.owner=? ORDER BY d.label`,
  );
  const remove = db.prepare("DELETE FROM devices WHERE id=? AND account=?");
  const insert = db.prepare(
    "INSERT INTO devices(id,label,account,owner,credential) VALUES(?,?,?,?,?)",
  );
  const pending = new Map(),
    limits = new Map();
  let inFlight = 0;
  function sweep() {
    const now = provider.now();
    for (const [key, row] of pending)
      if (row.expires <= now) pending.delete(key);
    for (const [key, row] of limits) if (row.expires <= now) limits.delete(key);
  }
  async function begin(ip, label) {
    sweep();
    if (!validLabel(label)) return [400, { error: "invalid_label" }];
    const limit = limits.get(ip) || {
      count: 0,
      expires: provider.now() + 60000,
    };
    if (
      limit.count >= 5 ||
      inFlight >= 10 ||
      pending.size >= 128 ||
      limits.size >= 1024
    )
      return [429, { error: "rate_limit" }];
    limit.count++;
    limits.set(ip, limit);
    if (config.pairing) {
      const handle = random();
      let code;
      do {
        code = String(randomInt(100000000)).padStart(8, "0");
      } while ([...pending.values()].some((row) => row.code === code));
      pending.set(digest(handle), {
        label,
        code,
        expires: provider.now() + 300000,
        approved: false,
      });
      return [
        200,
        { provider: "pairing", code, handle, expires: 300, interval: 2 },
      ];
    }
    inFlight++;
    try {
      const response = await provider.begin(config);
      const { user_code, device_code, expires_in } = response;
      if (["unauthorized_client", "invalid_client"].includes(response.error))
        return [409, { error: "device_flow_disabled" }];
      if (!device_code || !user_code || !Number.isFinite(expires_in))
        throw Error();
      const interval = Math.max(5, Number(response.interval) || 5);
      const ttl = Math.min(900, expires_in);
      const handle = random();
      pending.set(digest(handle), {
        code: device_code,
        label,
        interval,
        next: provider.now() + interval * 1000,
        expires: provider.now() + ttl * 1000,
      });
      return [
        200,
        {
          provider: "microsoft",
          verification_uri: response.verification_uri,
          handle,
          code: user_code,
          interval,
          expires: ttl,
        },
      ];
    } finally {
      inFlight--;
    }
  }
  function approve(code) {
    if (!config.pairing || !/^[0-9]{8}$/.test(code)) return false;
    sweep();
    for (const row of pending.values()) {
      if (row.code === code && !row.approved) {
        row.approved = true;
        return true;
      }
    }
    return false;
  }
  async function poll(handle) {
    const key = digest(handle);
    const row = pending.get(key);
    if (!row || row.expires <= provider.now())
      return [410, { error: "expired" }];
    if (config.pairing) {
      if (!row.approved) return [202, { interval: 2 }];
      pending.delete(key);
      return register(row.label, config.sharedOwner);
    }
    if (row.busy || row.next > provider.now())
      return [202, { interval: row.interval }];
    row.busy = true;
    try {
      const result = await provider.poll(config, row.code);
      if (["authorization_pending", "slow_down"].includes(result.error)) {
        if (result.error === "slow_down") row.interval += 5;
        row.next = provider.now() + row.interval * 1000;
        return [202, { interval: row.interval }];
      }
      pending.delete(key);
      if (["invalid_client", "unauthorized_client"].includes(result.error))
        return [409, { error: "device_flow_disabled" }];
      if (result.error === "expired_token") return [410, { error: "expired" }];
      if (!result.id_token) return [403, { error: "denied" }];
      const profile = await provider.profile(config, result.id_token);
      const owner = config.identity(profile);
      if (!owner || !granted(config, owner) || row.expires <= provider.now())
        return [403, { error: "denied" }];
      return register(row.label, owner);
    } finally {
      row.busy = false;
      row.next = provider.now() + row.interval * 1000;
    }
  }
  function register(label, owner) {
    const account = config.account(owner);
    if (
      db
        .prepare("SELECT 1 FROM devices WHERE account=? AND label=?")
        .get(account, label)
    )
      return [409, { error: "label_taken" }];
    const id = "kd_" + randomBytes(16).toString("hex"),
      token = random();
    if (config.keys.has(id)) throw Error();
    insert.run(id, label, account, owner, digest(token));
    return [200, { id, key: token, login: owner, label }];
  }
  function get(id) {
    if (typeof id !== "string" || !/^kd_[a-f0-9]{32}$/.test(id)) return;
    const d = find.get(id);
    if (d && d.account === config.account(d.owner) && granted(config, d.owner))
      return d;
  }
  return {
    begin,
    approve,
    poll,
    get,
    sweep,
    close: () => db.close(),
    list: (session) =>
      list
        .all(session.account, session.owner)
        .map(({ id, label, hidden }) =>
          hidden ? { id, label, hidden: true } : { id, label },
        ),
    hide: (id) => hide.run(id),
    restore: (id) => restore.run(id),
    canView(session, id) {
      const d = get(id);
      return d?.account === session.account && d.owner === session.owner;
    },
    rename(id, label) {
      const d = get(id);
      if (!d) return [403, { error: "denied" }];
      if (!validLabel(label)) return [400, { error: "invalid_label" }];
      if (
        db
          .prepare(
            "SELECT 1 FROM devices WHERE account=? AND label=? AND id<>?",
          )
          .get(d.account, label, id)
      )
        return [409, { error: "label_taken" }];
      db.prepare("UPDATE devices SET label=? WHERE id=? AND account=?").run(
        label,
        id,
        d.account,
      );
      return [200, { label }];
    },
    revoke(id, account) {
      return remove.run(id, account).changes === 1;
    },
  };
}
