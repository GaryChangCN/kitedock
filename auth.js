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
  const names = env.GITHUB_ALLOWED_USERS?.trim();
  const ids = env.GITHUB_ALLOWED_IDS?.trim();
  if (!!names === !!ids) throw Error("Configure exactly one GitHub allowlist");
  const normalize = (value) =>
    names ? value.trim().replace(/^@/, "").toLowerCase() : value.trim();
  const owners = new Set((names || ids).split(",").map(normalize));
  const pattern = names
    ? /^[a-z0-9](?:[a-z0-9_-]{0,37}[a-z0-9])?$/
    : /^[1-9]\d{0,19}$/;
  if (
    ![...owners].every((value) => pattern.test(value)) ||
    !env.GITHUB_CLIENT_ID?.trim() ||
    !env.GITHUB_CLIENT_SECRET?.trim()
  )
    throw Error("Invalid GitHub OAuth credentials or allowlist");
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
        throw Error("DEVICE_ACCESS must reference allowed GitHub accounts");
      access.set(id, new Set(ids));
    }
    if (access.size !== keys.size)
      throw Error("Missing device assignment in DEVICE_ACCESS");
  }
  return {
    // Only the authenticated GitHub response determines the identity.
    database: env.KITEDOCK_DB || ":memory:",
    identity(profile) {
      if (
        !Number.isSafeInteger(profile?.id) ||
        profile.id <= 0 ||
        typeof profile.login !== "string" ||
        !/^[a-zA-Z0-9_-]{1,39}$/.test(profile.login)
      )
        return;
      return names ? profile.login.toLowerCase() : String(profile.id);
    },
    access,
    origin,
    host: new URL(origin).host,
    owners,
    keys,
    client: env.GITHUB_CLIENT_ID,
    secret: env.GITHUB_CLIENT_SECRET,
  };
}

async function github(config, code, verifier) {
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: { Accept: "application/json" },
    body: new URLSearchParams({
      client_id: config.client,
      client_secret: config.secret,
      code,
      redirect_uri: config.origin + "/auth/callback",
      code_verifier: verifier,
    }),
  });
  if (!response.ok) throw Error();
  const { access_token } = await response.json();
  if (!access_token) throw Error();
  return githubUser(access_token);
}

export async function githubUser(access_token) {
  const user = await fetch("https://api.github.com/user", {
    headers: {
      Authorization: "Bearer " + access_token,
      "User-Agent": "kitedock",
    },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!user.ok) throw Error();
  const { id, login } = await user.json();
  return { id, login };
}

export function auth(config, identify = github) {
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
        binding = random();
      states.set(state, { binding, verifier, expires: Date.now() + 300000 });
      const params = new URLSearchParams({
        client_id: config.client,
        redirect_uri: config.origin + "/auth/callback",
        scope: "",
        state,
        code_challenge: digest(verifier),
        code_challenge_method: "S256",
      });
      return redirect(
        "https://github.com/login/oauth/authorize?" + params,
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
      profile = await identify(config, code, saved.verifier);
      owner = config.identity(profile);
    } catch {
      return deny();
    }
    if (!config.owners.has(owner)) return deny();
    revoke(read(req, sessionName));
    const id = random();
    if (sessions.size >= 128) revoke(sessions.keys().next().value);
    sessions.set(id, {
      owner,
      account: String(profile.id),
      login: profile.login,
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
