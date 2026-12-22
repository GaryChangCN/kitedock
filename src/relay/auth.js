import { microsoft, identifyMicrosoft, uuid, scope } from "./microsoft.js";
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { pairingSettings } from "./access.js";

export const random = () => randomBytes(32).toString("base64url");
export const digest = (value) =>
  createHash("sha256").update(value).digest("base64url");
const sessionSeconds = 30 * 24 * 60 * 60;
const sessionLifetime = sessionSeconds * 1000;
const renewalInterval = 5 * 60 * 1000;
const stateName = (state) => "__Host-kd_state_" + state;
export function granted(config, owner) {
  return config.owners.has(owner) || !!config.invites?.allows(owner);
}

// Only render fixed messages and validated UUIDs, never OAuth response text.
function failure(res, reason, message, owner = "") {
  res.writeHead(403, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>登录帮助 · KiteDock</title><script src="/theme.js"></script>
    <link rel="stylesheet" href="/style.css"></head><body class="signin"><article>
    <div class="brand"><img src="/favicon.svg" alt=""/><strong>Kite<span>Dock</span></strong></div>
    <h1>登录未完成</h1><p>${message}</p>
    ${owner ? '<p class="oid">对象 ID<br><code>' + owner + "</code></p>" : ""}
    <a href="/auth/login">重新使用 Microsoft 登录 →</a>
    <a class="minor" href="/invite">输入一次性邀请码</a>
    <small>排查代码 · ${reason}</small>
    </article></body></html>`);
}
const cookie = (name, value, seconds) =>
  name +
  "=" +
  value +
  "; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=" +
  seconds;
function read(req, name) {
  return (req.headers.cookie || "")
    .split(/; */)
    .find((s) => s.startsWith(name + "="))
    ?.slice(name.length + 1);
}

export function settings(env) {
  if (["pairing", "lan"].includes(env.KITEDOCK_AUTH))
    return pairingSettings(env);
  if (env.KITEDOCK_AUTH && env.KITEDOCK_AUTH !== "microsoft")
    throw Error("KITEDOCK_AUTH must be microsoft or pairing");
  const origin = env.PUBLIC_ORIGIN;
  if (
    !origin ||
    !/^https:\/\/[a-zA-Z0-9.-]+(:\d+)?$/.test(origin) ||
    new URL(origin).origin !== origin
  )
    throw Error(
      "Set PUBLIC_ORIGIN to a canonical https origin without a trailing slash",
    );
  const normalize = (v) => v.trim().toLowerCase();
  const oidc = microsoft(
    normalize(env.MICROSOFT_CLIENT_ID || ""),
    normalize(env.MICROSOFT_TENANT_ID || "") || undefined,
  );
  const secret = env.MICROSOFT_CLIENT_SECRET?.trim();
  if (!secret) throw Error("Set MICROSOFT_CLIENT_SECRET");
  const ids = env.MICROSOFT_ALLOWED_IDS?.trim();
  const owners = new Set(ids ? ids.split(",").map(normalize) : []);
  if (![...owners].every((id) => uuid.test(id)))
    throw Error("Use Microsoft object IDs in MICROSOFT_ALLOWED_IDS");
  const keys = new Map();
  if (!env.KITEDOCK_DB && !env.DEVICE_KEYS)
    throw Error("Set KITEDOCK_DB for persistent device registration");
  for (const item of env.DEVICE_KEYS ? env.DEVICE_KEYS.split(",") : []) {
    const pair = /^([a-z0-9_-]{1,40}):([\w-]{43})$/.exec(item.trim());
    if (!pair || keys.has(pair[1]) || [...keys.values()].includes(pair[2]))
      throw Error("Invalid or duplicate DEVICE_KEYS");
    keys.set(pair[1], pair[2]);
  }
  // Expanding the login allowlist must never grant implicit device access.
  const access = new Map();
  const policy = env.DEVICE_ACCESS?.trim();
  if (!policy && (owners.size === 1 || keys.size === 0)) {
    for (const id of keys.keys()) access.set(id, owners);
  } else {
    for (const entry of (policy || "").split(",")) {
      const [id, users, ...extra] = entry.trim().split(":");
      if (!keys.has(id) || access.has(id) || !users || extra.length)
        throw Error("Assign every device once in DEVICE_ACCESS");
      const ids = users.split("+").map(normalize);
      if (!ids.every((user) => owners.has(user)))
        throw Error("DEVICE_ACCESS must reference allowed Microsoft accounts");
      access.set(id, new Set(ids));
    }
    if (access.size !== keys.size)
      throw Error("Missing device assignment in DEVICE_ACCESS");
  }
  return {
    ...oidc,
    secret,
    database: env.KITEDOCK_DB || ":memory:",
    identity(profile) {
      return typeof profile?.id === "string" && uuid.test(profile.id)
        ? profile.id
        : undefined;
    },
    account: (id) => "ms:" + oidc.tenant + ":" + id,
    access,
    origin,
    host: new URL(origin).host,
    owners,
    keys,
  };
}

export function auth(config, identify = identifyMicrosoft) {
  const secure = config.origin.startsWith("https:");
  const sessionName = !secure
    ? "kd_pairing_" + (new URL(config.origin).port || "80")
    : config.pairing
      ? "__Host-kd_pairing"
      : "__Host-kd_session";
  const sessionCookie = (value, seconds) =>
    config.pairing
      ? sessionName +
        "=" +
        value +
        (secure ? "; Secure" : "") +
        "; HttpOnly; SameSite=Strict; Path=/; Max-Age=" +
        seconds
      : cookie(sessionName, value, seconds);
  const states = new Map(),
    sockets = new Map();
  // Only completed logins survive a restart. Neither the bearer cookie nor
  // Microsoft's tokens, state, nonce or PKCE verifier belong on disk.
  // Restarting a pairing-code relay (including a password change) ends all browser sessions.
  const db = new DatabaseSync(config.pairing ? ":memory:" : config.database);
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS web_sessions(
      key TEXT PRIMARY KEY, scope TEXT NOT NULL, owner TEXT NOT NULL,
      name TEXT NOT NULL, username TEXT NOT NULL, expires INTEGER NOT NULL
    ) STRICT`);
  const scopeId = JSON.stringify([config.origin, config.tenant, config.client]);
  const lookup = db.prepare(
    "SELECT owner,name,username,expires FROM web_sessions WHERE scope=? AND key=?",
  );
  const insert = db.prepare(
    "INSERT INTO web_sessions(key,scope,owner,name,username,expires) VALUES(?,?,?,?,?,?)",
  );
  const extend = db.prepare(
    "UPDATE web_sessions SET expires=? WHERE scope=? AND key=? AND expires>?",
  );
  const remove = db.prepare("DELETE FROM web_sessions WHERE scope=? AND key=?");
  const list = db.prepare(
    "SELECT key,owner,expires FROM web_sessions WHERE scope=? ORDER BY expires,rowid",
  );
  function sessionKey(req) {
    const value = read(req, sessionName);
    if (value && /^[\w-]{43}$/.test(value)) return digest(value);
  }
  function disconnect(key) {
    const group = sockets.get(key);
    sockets.delete(key);
    if (group) for (const ws of group) ws.close(4003, "Session ended");
  }
  function revoke(key) {
    if (!key) return;
    remove.run(scopeId, key);
    disconnect(key);
  }
  function sweep() {
    const now = Date.now();
    for (const [k, s] of states) if (now >= s.expires) states.delete(k);
    const valid = new Set();
    for (const { key, owner, expires } of list.all(scopeId)) {
      if (expires <= now || !granted(config, owner)) revoke(key);
      else valid.add(key);
    }
    for (const key of sockets.keys()) if (!valid.has(key)) disconnect(key);
    return valid;
  }
  sweep();
  function session(req, renewResponse) {
    const key = sessionKey(req);
    if (!key) return;
    const row = lookup.get(scopeId, key);
    const now = Date.now();
    if (!row || row.expires <= now || !granted(config, row.owner)) {
      if (row) revoke(key);
      else disconnect(key);
      return;
    }
    if (
      renewResponse &&
      now + sessionLifetime - row.expires >= renewalInterval
    ) {
      if (!extend.run(now + sessionLifetime, scopeId, key, now).changes) return;
      renewResponse.setHeader(
        "Set-Cookie",
        sessionCookie(read(req, sessionName), sessionSeconds),
      );
    }
    const { owner, name, username } = row;
    return {
      key,
      owner,
      account: config.account(owner),
      login: owner,
      profile: { name, username },
    };
  }
  function issue(req, owner, profile) {
    revoke(sessionKey(req));
    const id = random();
    const valid = sweep();
    if (valid.size >= 128) revoke(valid.values().next().value);
    insert.run(
      digest(id),
      scopeId,
      owner,
      profile.name || "",
      profile.username || "",
      Date.now() + sessionLifetime,
    );
    return sessionCookie(id, sessionSeconds);
  }
  async function handle(req, res, path) {
    const deny = () => res.writeHead(403).end("Access denied");
    const redirect = (Location, cookies) =>
      res.writeHead(303, { Location, "Set-Cookie": cookies }).end();
    if (req.method === "POST" && path === "/auth/renew") {
      if (req.headers.origin !== config.origin) return deny();
      return res.writeHead(session(req, res) ? 204 : 401).end();
    }
    if (req.method === "POST" && path === "/auth/logout") {
      if (req.headers.origin !== config.origin) return deny();
      revoke(sessionKey(req));
      res.setHeader("Set-Cookie", sessionCookie("", 0));
      return res.writeHead(204).end();
    }
    if (config.pairing) return deny();
    let invite;
    if (path === "/auth/invite" && req.method === "POST") {
      if (
        req.headers.origin !== config.origin ||
        req.headers["content-type"]?.split(";")[0] !==
          "application/x-www-form-urlencoded"
      )
        return failure(
          res,
          "INVITE_ORIGIN",
          "无法验证邀请页面来源。请使用本站浏览器页面重新提交。",
        );
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 2048) return res.writeHead(413).end();
      }
      const form = new URLSearchParams(body);
      invite = config.invites.check(
        form.get("email"),
        form.get("code")?.trim(),
      );
      if (!invite)
        return failure(
          res,
          "INVITE_INVALID",
          "邮箱或邀请码不匹配，或邀请已使用或过期。请核对后重新输入。",
        );
    } else if (req.method !== "GET") return deny();
    if (path === "/auth/login" || invite) {
      sweep();
      if (states.size >= 1024) return res.writeHead(429).end();
      const state = random(),
        verifier = random(),
        nonce = random(),
        binding = random();
      states.set(state, {
        binding,
        verifier,
        nonce,
        invite,
        expires: Date.now() + 600000,
      });
      const params = new URLSearchParams({
        client_id: config.client,
        redirect_uri: config.origin + "/auth/callback",
        scope: invite ? scope + " email" : scope,
        nonce,
        response_type: "code",
        response_mode: "query",
        // A browser may already be signed into a different Microsoft account.
        prompt: "select_account",
        state,
        code_challenge: digest(verifier),
        code_challenge_method: "S256",
      });
      return redirect(
        config.base + "authorize?" + params,
        cookie(stateName(state), binding, 600),
      );
    }
    if (path !== "/auth/callback") return deny();
    const params = new URL(req.url, config.origin).searchParams;
    const state = params.get("state"),
      code = params.get("code"),
      saved = states.get(state);
    if (!saved || saved.expires <= Date.now())
      return failure(
        res,
        "LOGIN_EXPIRED",
        "登录链接已过期、已使用或服务已重启。请重新登录，避免刷新回调页面。",
      );
    if (read(req, stateName(state)) !== saved.binding)
      return failure(
        res,
        "LOGIN_COOKIE",
        "找不到本次登录的 Cookie。请在同一浏览器完成登录，允许本站保存 Cookie。",
      );
    states.delete(state);
    if (!code)
      return failure(
        res,
        "MICROSOFT_CANCELLED",
        "Microsoft 未完成授权。请核对账号并重新登录。",
      );
    let owner, profile;
    try {
      profile = await identify(config, code, saved.verifier, saved.nonce);
      owner = config.identity(profile);
    } catch (error) {
      if (
        ["TimeoutError", "AbortError"].includes(error.name) ||
        error.cause?.code
      ) {
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        return res
          .writeHead(502)
          .end("暂时无法连接 Microsoft 登录服务。请检查服务器网络后重新登录。");
      }
      return failure(
        res,
        error.message === "Microsoft code exchange failed"
          ? "TOKEN_EXCHANGE"
          : "TOKEN_VERIFY",
        "Microsoft 身份校验失败。请从本站重新登录，若仍失败，将下方排查代码提供给管理员。",
      );
    }
    if (!owner)
      return failure(res, "MISSING_ID", "无法确认微软账号身份，请重新登录。");
    if (saved.invite && !config.invites.bind(saved.invite, profile))
      return failure(
        res,
        "INVITE_BIND",
        "无法绑定。请确认微软账号返回的主邮箱与受邀邮箱一致，且邀请仍有效、账号尚未绑定。",
      );
    if (!granted(config, owner))
      return failure(
        res,
        "NOT_ALLOWED",
        "该 Microsoft 账号尚未获准。请使用邀请码绑定，或将下方对象 ID 提供给管理员。",
        owner,
      );
    return redirect("/", [
      cookie(stateName(state), "", 0),
      issue(req, owner, profile),
    ]);
  }
  return {
    handle,
    issue,
    sweep,
    session,
    close: () => db.close(),
    attach({ key }, ws) {
      const group = sockets.get(key) ?? new Set();
      sockets.set(key, group);
      group.add(ws);
      ws.once("close", () => {
        group.delete(ws);
        if (!group.size) sockets.delete(key);
      });
    },
  };
}
