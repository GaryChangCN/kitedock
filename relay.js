import { readLabel } from "./label.js";
import { invitations } from "./invite.js";
import { pairing } from "./pairing.js";
import http from "node:http";
import { gzip, gunzip } from "node:zlib";
import { promisify } from "node:util";
import { readFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import { settings, auth, digest, random } from "./auth.js";

import { applications } from "./public/apps.js";
const files = new Map(
  [
    "index.html",
    "app.js",
    "stream.js",
    "board.js",
    "workspace.js",
    "activity.js",
    "keyboard.js",
    "editing.js",
    "picker.js",
    "setup.js",
    "apps.js",
    "latency.js",
    "style.css",
    "frame.html",
    "dom.js",
    "images.js",
    "renderer.js",
    "theme.js",
    "favicon.svg",
    "codex.png",
    "dsh.svg",
    "opencode.svg",
    "opencode-dark.svg",
    "login.html",
    "invite.html",
    "devices.html",
    "manage.js",
  ].map((name) => [
    "/" + name,
    [
      readFileSync(new URL("./public/" + name, import.meta.url)),
      {
        html: "text/html",
        css: "text/css",
        js: "text/javascript",
        svg: "image/svg+xml",
        png: "image/png",
      }[name.split(".").pop()],
    ],
  ]),
);
function device(req, config, paired) {
  if (req.headers.origin !== undefined) return;
  const id = req.headers["x-mirror-device"],
    expected = config.keys.get(id) ?? paired.get(id)?.credential;
  const token = /^Bearer ([\w-]{43})$/.exec(
    req.headers.authorization || "",
  )?.[1];
  if (
    token &&
    expected &&
    timingSafeEqual(Buffer.from(digest(token)), Buffer.from(expected))
  )
    return id;
}
const progressProtocol = "kitedock.dom.v3";
const snapshotProtocol = "kitedock.dom.v4";
const compress = promisify(gzip),
  expand = promisify(gunzip);
const maxPatch = 16 * 1024 * 1024;
let optimizing = 0;

// Only the first large snapshot is repacked. The relay keeps no cross-session
// cache. Send the original compressed bytes if busy or the patch is unfamiliar.
async function optimizeSnapshot(data, knownStyle) {
  if (optimizing >= 2) return data;
  optimizing++;
  try {
    const raw = await expand(data.subarray(5), { maxOutputLength: maxPatch });
    const patch = JSON.parse(raw.toString());
    if (
      patch.type !== "dom" ||
      !patch.root ||
      typeof patch.css !== "string" ||
      patch.css.length < 32768
    )
      return data;
    patch.cssDigest = digest(patch.css);
    if (knownStyle === patch.cssDigest) delete patch.css;
    const json = JSON.stringify(patch);
    if (Buffer.byteLength(json) > maxPatch) return data;
    const bytes = await compress(json, { level: 6 });
    return bytes.length + 5 < data.length
      ? Buffer.concat([data.subarray(0, 5), bytes])
      : data;
  } catch {
    return data;
  } finally {
    optimizing--;
  }
}

function send(dst, data, binary) {
  if (dst?.readyState !== 1) return;
  if (dst.bufferedAmount > maxPatch) return dst.close(4011, "Backpressure");
  dst.send(data, { binary });
}

function forwardDesktop(src, dst) {
  let firstDOM =
    dst.protocol === progressProtocol || dst.protocol === snapshotProtocol;
  let backlog,
    pendingBytes = 0;
  function snapshot(data) {
    if (dst.readyState !== 1) return;
    if (data.length <= 32768) return send(dst, data, true);
    for (let offset = 0; offset < data.length; offset += 32768) {
      const header = Buffer.alloc(9);
      header[4] = 6;
      header.writeUInt32BE(data.length, 5);
      send(
        dst,
        Buffer.concat([header, data.subarray(offset, offset + 32768)]),
        true,
      );
    }
  }
  src.on("message", (data, binary) => {
    if (src.readyState !== 1 || dst.readyState !== 1) return;
    if (backlog) {
      pendingBytes += data.length;
      if (pendingBytes > maxPatch || backlog.length >= 512)
        return dst.close(4011, "Backpressure");
      backlog.push([data, binary]);
      return;
    }
    if (
      firstDOM &&
      binary &&
      data.length > 32768 &&
      data.readUInt32BE(0) === 0 &&
      data[4] === 1
    ) {
      firstDOM = false;
      if (dst.protocol === progressProtocol) return snapshot(data);
      // ws can deliver multiple messages in the same read. Never allow a
      // subsequent mutation or image to overtake the asynchronous snapshot.
      backlog = [];
      optimizeSnapshot(data, dst.knownStyle).then((bytes) => {
        snapshot(bytes);
        for (const [chunk, isBinary] of backlog) send(dst, chunk, isBinary);
        backlog = null;
      });
      return;
    }
    if (binary || data.length > 4096) firstDOM = false;
    send(dst, data, binary);
  });
}
export function relay(env = process.env, identify, provider) {
  const config = settings(env);
  config.invites = invitations(config.database, config.tenant);
  const login = auth(config, identify),
    paired = pairing(config, provider);
  const mayView = (session, id) =>
    config.access.get(id)?.has(session.owner) === true ||
    paired.canView(session, id);
  const agents = new Map(),
    streams = new Map(),
    current = new Map();
  const server = http.createServer((req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Strict-Transport-Security", "max-age=31536000");
    res.setHeader(
      "Content-Security-Policy",
      req.url === "/frame.html"
        ? "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-same-origin"
        : "default-src 'none'; script-src 'self'; frame-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self' wss://" +
            config.host +
            "; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    if (req.headers.host !== config.host || !/^\/(?!\/)/.test(req.url))
      return res.writeHead(403).end();
    const path = req.url.split("?")[0];
    if (path.startsWith("/auth/"))
      return login.handle(req, res, path).catch(() => res.writeHead(500).end());
    if (path === "/invite" && req.method === "GET") {
      // Preserve the same-origin POST Origin for CSRF validation.
      res.setHeader("Referrer-Policy", "same-origin");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://login.microsoftonline.com https://login.microsoft.com https://login.live.com",
      );
      return res
        .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        .end(files.get("/invite.html")[0]);
    }
    // Device polling, asset loads and websocket reconnects are not user activity.
    const entering =
      req.method === "GET" &&
      ["/", "/index.html", "/devices.html"].includes(path) &&
      req.headers["sec-fetch-site"] !== "cross-site";
    const session = login.session(req, entering ? res : undefined);
    if (
      path.startsWith("/api/cli/") ||
      path === "/api/paired" ||
      path.startsWith("/api/hide/") ||
      path.startsWith("/api/restore/") ||
      path.startsWith("/api/revoke/")
    ) {
      return manage(req, res, path, session).catch(() =>
        res.writeHead(502).end(),
      );
    }
    if (req.method !== "GET") return res.writeHead(405).end();
    if (path === "/favicon.ico")
      return res.writeHead(302, { Location: "/favicon.svg" }).end();
    if (
      !session &&
      !["/", "/style.css", "/theme.js", "/favicon.svg"].includes(path)
    )
      return res.writeHead(401).end();
    if (path === "/api/me") {
      return res
        .writeHead(200, { "Content-Type": "application/json; charset=utf-8" })
        .end(JSON.stringify(session.profile));
    }
    if (path === "/api/devices") {
      const list = [...agents.values()]
        .filter((a) => a.apps.length && mayView(session, a.id))
        .map(({ id, apps }) => ({
          id,
          label: paired.get(id)?.label ?? id,
          apps,
        }));
      if (req.url === "/api/devices?offline=1") {
        for (const d of list)
          d.apps = d.apps.map((a) => ({
            ...a,
            busy: current.has(d.id + "/" + a.id),
          }));
        const online = new Set(list.map((d) => d.id));
        for (const d of paired.list(session)) {
          if (!d.hidden && !online.has(d.id))
            list.push({ ...d, apps: [], offline: !agents.has(d.id) });
        }
      }
      return res
        .writeHead(200, {
          "Content-Type": "application/json",
          "X-Mirror-Auth": "microsoft",
          "X-KiteDock-User": session.login,
        })
        .end(JSON.stringify(list));
    }
    const file = files.get(
      path === "/" ? (session ? "/index.html" : "/login.html") : path,
    );
    if (!file) return res.writeHead(404).end();
    res
      .writeHead(200, { "Content-Type": file[1] + "; charset=utf-8" })
      .end(file[0]);
  });
  function unpair(id, account) {
    if (!paired.revoke(id, account)) return false;
    for (const s of streams.values()) if (s.agent.id === id) finish(s, 4004);
    const a = agents.get(id);
    agents.delete(id);
    a?.ws.close(4004, "Device revoked");
    return true;
  }
  async function manage(req, res, path, session) {
    const send = (status, body = {}) =>
      res
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify(body));
    if (path === "/api/paired" && req.method === "GET" && session) {
      return send(200, {
        user: session.login,
        devices: paired
          .list(session)
          .map((row) => ({ ...row, online: agents.has(row.id) })),
      });
    }
    if (req.method !== "POST") return send(403);
    const action = /^\/api\/(revoke|hide|restore)\/([^/]+)$/.exec(path);
    if (action) {
      if (!session || req.headers.origin !== config.origin) return send(403);
      const [, operation, id] = action;
      if (!paired.canView(session, id)) return send(403);
      if (operation === "revoke")
        return send(unpair(id, session.account) ? 200 : 403);
      if (operation === "hide") {
        // An offline row may have reconnected while the dialog was open.
        if (agents.has(id)) return send(409);
        paired.hide(id);
      } else paired.restore(id);
      return send(200);
    }
    if (
      req.headers.origin !== undefined ||
      req.headers.cookie ||
      !path.startsWith("/api/cli/")
    )
      return send(403);
    if (path === "/api/cli/begin") {
      const ip = req.headers["cf-connecting-ip"] || req.socket.remoteAddress;
      return send(...(await paired.begin(ip, readLabel(req.headers))));
    }
    if (path === "/api/cli/poll") {
      const handle = /^Bearer ([\w-]{43})$/.exec(
        req.headers.authorization || "",
      )?.[1];
      if (!handle) return send(403);
      return send(...(await paired.poll(handle)));
    }
    if (path === "/api/cli/rename") {
      const id = device(req, config, paired);
      if (!id || config.keys.has(id)) return send(403);
      return send(...paired.rename(id, readLabel(req.headers)));
    }
    if (path === "/api/cli/logout") {
      const id = device(req, config, paired);
      const row = paired.get(id);
      return send(row && unpair(id, row.account) ? 200 : 403);
    }
    return send(404);
  }
  const web = new WebSocketServer({
    noServer: true,
    handleProtocols(protocols, req) {
      if (req.url.endsWith("/dom") && protocols.has(snapshotProtocol))
        return snapshotProtocol;
      if (req.url.endsWith("/dom") && protocols.has(progressProtocol))
        return progressProtocol;
      return protocols.values().next().value;
    },
    maxPayload: 131072,
    perMessageDeflate: false,
  });
  const pipe = new WebSocketServer({
    noServer: true,
    maxPayload: 16 * 1024 * 1024,
    perMessageDeflate: false,
  });
  function finish(s, code = 4010) {
    if (!streams.delete(s.ticket)) return;
    if (current.get(s.key) === s) current.delete(s.key);
    clearTimeout(s.timer);
    s.viewer.close(code);
    s.remote?.close();
  }
  function register(ws, id) {
    if (!config.keys.has(id)) paired.restore(id);
    const agent = { ws, id, apps: [] };
    agents.set(id, agent);
    ws.on("message", (raw, binary) => {
      if (binary || raw.length > 1024) return ws.close(1008);
      try {
        const info = JSON.parse(raw);
        if (!Array.isArray(info) || info.length > applications.size)
          throw Error();
        const apps = new Map();
        for (const { id, online } of info) {
          if (!applications.has(id) || typeof online !== "boolean")
            throw Error();
          apps.set(id, {
            id,
            label: applications.get(id).label,
            online,
            channels: applications.get(id).channels,
          });
        }
        agent.apps = [...apps.values()];
      } catch {
        ws.close(1008);
      }
    });
    ws.once("close", () => {
      if (agents.get(id) === agent) agents.delete(id);
      for (const s of streams.values()) if (s.agent === agent) finish(s);
    });
  }
  function view(viewer, session, agent, app, channel, protocols = "") {
    const key = agent.id + "/" + app;
    const active = current.get(key);
    // Page IDs coordinate automatic retries only. Authentication and device
    // grants have already been checked, and manual takeover remains explicit.
    const tag =
      /(?:^|,\s*)kitedock\.(resume|viewer)\.([a-f0-9-]{36})(?=,|$)/.exec(
        protocols,
      );
    const page = tag?.[2];
    if (
      active &&
      tag?.[1] === "resume" &&
      (active.page !== page || active.session.key !== session.key)
    )
      return viewer.close(4001, "Already controlled");
    if (active) finish(active, 4001);
    const ticket = random(),
      s = { key, ticket, session, agent, viewer, page };
    streams.set(ticket, s);
    current.set(key, s);
    login.attach(session, viewer);
    viewer.once("close", () => finish(s));
    viewer.on("message", (raw, binary) => {
      if (viewer.readyState !== 1) return;
      if (viewer.protocol === snapshotProtocol && !binary && raw.length <= 64) {
        const control = raw.toString();
        // A ping can sit behind the snapshot for longer than a heartbeat.
        // The browser sends receipts as it consumes chunks, in the reverse direction.
        if (control === "dom:progress") {
          viewer.alive = true;
          return;
        }
        if (/^dom:css:[a-zA-Z0-9_-]{43}$/.test(control)) {
          viewer.knownStyle = control.slice(8);
          return;
        }
      }
      send(s.remote, raw, binary);
    });
    s.timer = setTimeout(() => finish(s, 4013), 12000);
    agent.ws.send(
      JSON.stringify({
        ticket,
        app,
        channel,
        modern:
          viewer.protocol === "kitedock.v2" ||
          viewer.protocol === progressProtocol ||
          viewer.protocol === snapshotProtocol,
      }),
    );
  }
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    const deny = () =>
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    if (req.headers.host !== config.host) return deny();
    function accept(wss, fn) {
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.alive = true;
        ws.on("pong", () => (ws.alive = true));
        ws.on("error", () => ws.terminate());
        fn(ws);
      });
    }
    const id = device(req, config, paired);
    if (id && req.url === "/agent" && !agents.has(id))
      return accept(web, (ws) => register(ws, id));
    if (id && req.url === "/stream") {
      const s = streams.get(req.headers["x-mirror-ticket"]);
      if (
        !s ||
        s.agent !== agents.get(id) ||
        s.remote ||
        s.viewer.readyState !== 1
      )
        return deny();
      return accept(pipe, (ws) => {
        clearTimeout(s.timer);
        s.remote = ws;
        const progress =
          s.viewer.protocol === progressProtocol ||
          s.viewer.protocol === snapshotProtocol;
        if (progress) s.viewer.send('{"type":"desktopReady"}');
        forwardDesktop(ws, s.viewer);
        ws.once("close", (code) =>
          finish(s, [4008, 4011, 4012].includes(code) ? code : 4010),
        );
      });
    }
    const session = login.session(req);
    const match =
      /^\/mirror\/([a-z0-9_-]{1,40})\/([a-z0-9_-]{1,40})\/(dom|frames)$/.exec(
        req.url,
      );
    if (!session || !match || req.headers.origin !== config.origin)
      return deny();
    if (!mayView(session, match[1])) return deny();
    const agent = agents.get(match[1]);
    if (
      !agent ||
      agent.ws.readyState !== 1 ||
      !agent.apps.some(
        (a) => a.id === match[2] && a.channels.includes(match[3]),
      )
    )
      return deny();
    accept(web, (ws) =>
      view(
        ws,
        session,
        agent,
        match[2],
        match[3],
        req.headers["sec-websocket-protocol"],
      ),
    );
  });
  const heartbeat = setInterval(() => {
    login.sweep();
    paired.sweep();
    for (const [id, agent] of agents)
      if (!config.keys.has(id) && !paired.get(id)) agent.ws.close(4004);
    for (const group of [web, pipe])
      for (const ws of group.clients) {
        if (!ws.alive) ws.terminate();
        else if (ws.readyState === 1) {
          ws.alive = false;
          ws.ping();
        }
      }
  }, 20000);
  heartbeat.unref();
  server.on("close", () => {
    clearInterval(heartbeat);
    login.close();
    paired.close();
    config.invites.close();
  });
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  relay().listen(8080, "0.0.0.0", () => console.log("KiteDock relay ready"));
