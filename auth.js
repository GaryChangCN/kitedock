import { microsoft, identifyMicrosoft, uuid, scope } from "./microsoft.js";
import { createHash, randomBytes } from "node:crypto";

export const random = () => randomBytes(32).toString("base64url");
export const digest = (value) =>
  createHash("sha256").update(value).digest("base64url");
const sessionName = "__Host-kd_session";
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
    for (const [k, s] of sessions)
      if (now >= s.expires || !granted(config, s.owner)) revoke(k);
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
      cookie(stateName(state), "", 0),
      cookie(sessionName, id, 8 * 3600),
    ]);
  }
  return {
    handle,
    sweep,
    session(req) {
      const s = find(req);
      return s?.expires > Date.now() && granted(config, s.owner)
        ? s
        : undefined;
    },
  };
}
