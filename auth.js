import { microsoft, identifyMicrosoft, uuid, scope } from "./microsoft.js";
import { createHash, randomBytes } from "node:crypto";

export const random = () => randomBytes(32).toString("base64url");
export const digest = (value) =>
  createHash("sha256").update(value).digest("base64url");
const sessionName = "__Host-kd_session";
const stateName = "__Host-kd_state";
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
  const states = new Map(),
    sessions = new Map();
  const find = (req) => sessions.get(read(req, sessionName));
  function revoke(key) {
    const s = sessions.get(key);
    sessions.delete(key);
    if (s) for (const ws of s.sockets) ws.close(4003, "Session ended");
  }
  function sweep() {
    const now = Date.now();
    for (const [k, s] of states) if (now >= s.expires) states.delete(k);
    for (const [k, s] of sessions) if (now >= s.expires) revoke(k);
  }
  async function handle(req, res, path) {
    const deny = () => res.writeHead(403).end("Access denied");
    const redirect = (Location, cookies) =>
      res.writeHead(303, { Location, "Set-Cookie": cookies }).end();
    if (req.method === "POST" && path === "/auth/logout") {
      if (req.headers.origin !== config.origin) return deny();
      revoke(read(req, sessionName));
      res.setHeader("Set-Cookie", cookie(sessionName, "", 0));
      return res.writeHead(204).end();
    }
    if (req.method !== "GET") return deny();
    if (path === "/auth/login") {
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
        expires: Date.now() + 300000,
      });
      const params = new URLSearchParams({
        client_id: config.client,
        redirect_uri: config.origin + "/auth/callback",
        scope,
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
        cookie(stateName, binding, 300),
      );
    }
    if (path !== "/auth/callback") return deny();
    const params = new URL(req.url, config.origin).searchParams;
    const state = params.get("state"),
      code = params.get("code"),
      saved = states.get(state);
    if (
      !code ||
      !saved ||
      saved.expires <= Date.now() ||
      read(req, stateName) !== saved.binding
    )
      return deny();
    states.delete(state);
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
      return deny();
    }
    if (!owner) return deny();
    if (!config.owners.has(owner)) {
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      return res
        .writeHead(403)
        .end(
          "该 Microsoft 账号尚未获准。请让管理员将你的对象 ID 加入 MICROSOFT_ALLOWED_IDS。\n\n" +
            owner,
        );
    }
    revoke(read(req, sessionName));
    const id = random();
    if (sessions.size >= 128) revoke(sessions.keys().next().value);
    sessions.set(id, {
      owner,
      account: config.account(owner),
      login: owner,
      // Display metadata stays in this browser session, never in the device DB.
      profile: { name: profile.name || "", username: profile.username || "" },
      expires: Date.now() + 8 * 3600000,
      sockets: new Set(),
    });
    return redirect("/", [
      cookie(stateName, "", 0),
      cookie(sessionName, id, 8 * 3600),
    ]);
  }
  return {
    handle,
    sweep,
    session(req) {
      const s = find(req);
      return s?.expires > Date.now() ? s : undefined;
    },
  };
}
