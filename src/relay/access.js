import { createHash, timingSafeEqual } from "node:crypto";
import { pairingOrigin, privateIPv4 } from "../../public/network.js";

// This ID is persisted in pre-existing device records.
const sharedOwner = "lan";
const hash = (text) => createHash("sha256").update(text).digest();

export function pairingSettings(env) {
  const origin = env.PUBLIC_ORIGIN;
  if (
    !pairingOrigin(origin) ||
    (env.KITEDOCK_AUTH === "lan" && !privateIPv4(new URL(origin).hostname))
  )
    throw Error(
      "Use a canonical HTTPS origin or an HTTP private IPv4 origin for pairing",
    );
  if (!env.KITEDOCK_DB) throw Error("Set KITEDOCK_DB for device registration");
  if (
    env.DEVICE_KEYS ||
    env.DEVICE_ACCESS ||
    Object.keys(env).some((k) => k.startsWith("MICROSOFT_") && env[k])
  )
    throw Error(
      "Use separate configurations for pairing codes and Microsoft OAuth",
    );
  const password = env.KITEDOCK_ACCESS_PASSWORD ?? env.KITEDOCK_LAN_PASSWORD;
  if (
    !password ||
    password.trim().length < 12 ||
    password.length > 128 ||
    /[\r\n]/.test(password)
  )
    throw Error("Set a unique KITEDOCK_ACCESS_PASSWORD (12–128 characters)");
  const expected = hash(password);
  return {
    pairing: true,
    privateOnly: env.KITEDOCK_AUTH === "lan" || origin.startsWith("http://"),
    origin,
    host: new URL(origin).host,
    database: env.KITEDOCK_DB,
    sharedOwner,
    owners: new Set([sharedOwner]),
    account: () => "lan:local",
    keys: new Map(),
    access: new Map(),
    matches: (input) => timingSafeEqual(hash(input), expected),
  };
}

export function localPeer(address) {
  return address === "::1" || privateIPv4(address?.replace(/^::ffff:/, ""));
}

// No untrusted values are interpolated into the sign-in or approval page.
function page(res, pair, signedIn, secure, status = 200, message = "") {
  const title = pair ? "配对这台 Mac" : "配对码模式";
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; manifest-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
    <link rel="manifest" href="/manifest.webmanifest">
    <link rel="apple-touch-icon" href="/apple-touch-icon.png">
    <meta name="mobile-web-app-capable" content="yes">
    <meta name="apple-mobile-web-app-capable" content="yes">
    <meta name="apple-mobile-web-app-title" content="KiteDock">
    <meta name="theme-color" content="#f5f7fa">
    ${pair ? "" : '<script defer src="/install.js"></script>'}
    <title>${title} · KiteDock</title><script src="/theme.js"></script>
    <link rel="stylesheet" href="/style.css"></head><body class="signin"><article>
    <div class="brand"><img src="/favicon.svg" width="30" height="30" alt=""><strong>Kite<span>Dock</span></strong>
    ${pair ? "" : '<button id="install" type="button" hidden>安装应用</button>'}</div>
    <h1>${title}</h1>
    <p>${pair ? "输入你刚刚在 Mac 终端获得的 8 位配对码。只确认自己发起的请求。" : "输入中继的访问密码，查看和操作已配对的应用窗口。"}</p>
    ${message ? '<p role="alert">' + message + "</p>" : ""}
    <form class="access" action="${pair ? "/pair" : "/auth/password"}" method="post">
    ${signedIn ? "" : '<label>访问密码<input type="password" required name="password" maxlength="128" autocomplete="current-password" placeholder="启动中继时设置的密码"></label>'}
    ${pair ? '<label>一次性配对码<input inputmode="numeric" required pattern="[0-9]{8}" name="code" maxlength="8" autocomplete="one-time-code" placeholder="5 分钟内有效"></label>' : ""}
    <button type="submit">${pair ? "确认配对" : "登录"} →</button></form>
    ${pair ? '<a class="minor" href="/">返回控制台</a>' : ""}
    <small>${secure ? "" : "HTTP 传输未加密，仅限可信局域网。"}多人使用同一密码将共享全部设备权限。</small>
    </article></body></html>`);
}

export function pairingWeb(config, login, paired) {
  const secure = config.origin.startsWith("https:");
  const attempts = new Map();
  return async function handle(req, res, path) {
    const pair = path === "/pair";
    const signedIn = () => !!login.session(req);
    const render = (status, message) =>
      page(res, pair, signedIn(), secure, status, message);
    if (req.method === "GET") return render();
    if (
      req.method !== "POST" ||
      req.headers.origin !== config.origin ||
      req.headers["content-type"]?.split(";")[0] !==
        "application/x-www-form-urlencoded"
    )
      return res.writeHead(403).end();
    const now = Date.now(),
      ip = req.socket.remoteAddress;
    for (const [key, row] of attempts)
      if (row.until <= now) attempts.delete(key);
    const limit = attempts.get(ip) ?? { count: 0, until: now + 60000 };
    if (limit.count >= 10 || attempts.size >= 1024)
      return render(429, "尝试过于频繁，请一分钟后再试。");
    limit.count++;
    attempts.set(ip, limit);
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 2048) return res.writeHead(413).end();
    }
    const form = new URLSearchParams(body);
    const authenticated = signedIn();
    if (!authenticated && !config.matches(form.get("password") ?? ""))
      return render(403, "访问密码不正确，请重试。");
    if (pair && !paired.approve(form.get("code")))
      return render(400, "配对码无效、过期或已经使用。请核对终端中的配对码。");
    attempts.delete(ip);
    if (!authenticated)
      res.setHeader(
        "Set-Cookie",
        login.issue(req, config.sharedOwner, { name: "共享用户" }),
      );
    if (pair) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <title>已确认配对 · KiteDock</title><script src="/theme.js"></script>
        <link rel="stylesheet" href="/style.css"></head><body class="signin"><article>
        <h1>已确认配对</h1>
        <p>等待 Mac 完成配对并启动后台服务，然后在「我的设备」选择应用，点击「启动投屏」。如果提示需要重启应用，请先保存工作。</p>
        <a href="/">打开控制台 →</a></article></body></html>`);
    }
    return res.writeHead(303, { Location: "/" }).end();
  };
}
