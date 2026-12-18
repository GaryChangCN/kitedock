import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { digest, random, githubUser } from "./auth.js";

async function post(path, fields) {
  const res = await fetch("https://github.com/login/" + path, {
    method: "POST",
    headers: { Accept: "application/json" },
    body: new URLSearchParams(fields),
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw Error("GitHub unavailable");
  return res.json();
}
export const provider = {
  begin: (client_id) => post("device/code", { client_id, scope: "" }),
  poll: (client_id, device_code) =>
    post("oauth/access_token", {
      client_id,
      device_code,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    }),
  profile: githubUser,
  now: Date.now,
};

// The CLI holds a random request handle. The GitHub device code stays here.
// Only a hash of each long-lived, device-specific credential goes to disk.
export function pairing(config, github = provider) {
  const db = new DatabaseSync(config.database);
  db.exec(`CREATE TABLE IF NOT EXISTS devices(
    id TEXT PRIMARY KEY, label TEXT NOT NULL, account TEXT NOT NULL,
    owner TEXT NOT NULL, credential TEXT NOT NULL UNIQUE,
    UNIQUE(account,label)
  ) STRICT`);
  const find = db.prepare("SELECT * FROM devices WHERE id=?");
  const list = db.prepare(
    "SELECT id,label FROM devices WHERE account=? AND owner=? ORDER BY label",
  );
  const remove = db.prepare("DELETE FROM devices WHERE id=? AND account=?");
  const insert = db.prepare(
    "INSERT INTO devices(id,label,account,owner,credential) VALUES(?,?,?,?,?)",
  );
  const pending = new Map(),
    limits = new Map();
  let inFlight = 0;
  function sweep() {
    const now = github.now();
    for (const [key, row] of pending)
      if (row.expires <= now) pending.delete(key);
    for (const [key, row] of limits) if (row.expires <= now) limits.delete(key);
  }
  async function begin(ip, label) {
    sweep();
    if (typeof label !== "string" || !/^[a-zA-Z0-9_-]{1,40}$/.test(label))
      return [400, { error: "invalid_label" }];
    const limit = limits.get(ip) || { count: 0, expires: github.now() + 60000 };
    if (
      limit.count >= 5 ||
      inFlight >= 10 ||
      pending.size >= 128 ||
      limits.size >= 1024
    )
      return [429, { error: "rate_limit" }];
    limit.count++;
    limits.set(ip, limit);
    inFlight++;
    try {
      const response = await github.begin(config.client);
      const { user_code, device_code, expires_in } = response;
      if (response.error === "device_flow_disabled")
        return [409, { error: response.error }];
      if (!device_code || !user_code || !Number.isFinite(expires_in))
        throw Error();
      const interval = Math.max(5, Number(response.interval) || 5);
      const ttl = Math.min(900, expires_in);
      const handle = random();
      pending.set(digest(handle), {
        code: device_code,
        label,
        interval,
        next: github.now() + interval * 1000,
        expires: github.now() + ttl * 1000,
      });
      return [200, { handle, code: user_code, interval, expires: ttl }];
    } finally {
      inFlight--;
    }
  }
  async function poll(handle) {
    const key = digest(handle);
    const row = pending.get(key);
    if (!row || row.expires <= github.now()) return [410, { error: "expired" }];
    if (row.busy || row.next > github.now())
      return [202, { interval: row.interval }];
    row.busy = true;
    try {
      const result = await github.poll(config.client, row.code);
      if (["authorization_pending", "slow_down"].includes(result.error)) {
        if (result.error === "slow_down") row.interval += 5;
        row.next = github.now() + row.interval * 1000;
        return [202, { interval: row.interval }];
      }
      pending.delete(key);
      if (!result.access_token) return [403, { error: "denied" }];
      const profile = await github.profile(result.access_token);
      const owner = config.identity(profile);
      if (!owner || !config.owners.has(owner) || row.expires <= github.now())
        return [403, { error: "denied" }];
      const account = String(profile.id);
      if (
        db
          .prepare("SELECT 1 FROM devices WHERE account=? AND label=?")
          .get(account, row.label)
      )
        return [409, { error: "label_taken" }];
      const id = "kd_" + randomBytes(16).toString("hex"),
        token = random();
      if (config.keys.has(id)) throw Error();
      insert.run(id, row.label, account, owner, digest(token));
      return [200, { id, key: token, login: profile.login, label: row.label }];
    } finally {
      row.busy = false;
      row.next = github.now() + row.interval * 1000;
    }
  }
  function get(id) {
    if (typeof id !== "string" || !/^kd_[a-f0-9]{32}$/.test(id)) return;
    const d = find.get(id);
    if (d && config.owners.has(d.owner)) return d;
  }
  return {
    begin,
    poll,
    get,
    sweep,
    close: () => db.close(),
    list: (session) => list.all(session.account, session.owner),
    canView(session, id) {
      const d = get(id);
      return d?.account === session.account && d.owner === session.owner;
    },
    revoke(id, account) {
      return remove.run(id, account).changes === 1;
    },
  };
}
