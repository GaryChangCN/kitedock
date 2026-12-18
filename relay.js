import http from "node:http";
import { readFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import { settings, auth, digest, random } from "./auth.js";

const labels = new Map([
  ["dsh", "DeepSeek Harness"],
  ["codex", "Codex"],
]);
const files = new Map(
  [
    "index.html",
    "app.js",
    "style.css",
    "frame.html",
    "dom.js",
    "renderer.js",
    "login.html",
  ].map((name) => [
    "/" + name,
    [
      readFileSync(new URL("./public/" + name, import.meta.url)),
      { html: "text/html", css: "text/css", js: "text/javascript" }[
        name.split(".").pop()
      ],
    ],
  ]),
);
function device(req, config) {
  if (req.headers.origin !== undefined) return;
  const id = req.headers["x-mirror-device"],
    expected = config.keys.get(id);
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
function forward(src, dst) {
  src.on("message", (data, binary) => {
    if (src.readyState !== 1 || dst.readyState !== 1) return;
    if (dst.bufferedAmount > 16 * 1024 * 1024)
      return dst.close(4011, "Backpressure");
    dst.send(data, { binary });
  });
}
export function relay(env = process.env, identify) {
  const config = settings(env),
    login = auth(config, identify);
  const mayView = (session, id) =>
    config.access.get(id)?.has(session.owner) === true;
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
        ? "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-same-origin"
        : "default-src 'none'; script-src 'self'; frame-src 'self'; style-src 'self'; img-src blob:; connect-src 'self' wss://" +
            config.host +
            "; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    if (req.headers.host !== config.host || !/^\/(?!\/)/.test(req.url))
      return res.writeHead(403).end();
    const path = req.url.split("?")[0];
    if (path.startsWith("/auth/"))
      return login.handle(req, res, path).catch(() => res.writeHead(500).end());
    if (req.method !== "GET") return res.writeHead(405).end();
    const session = login.session(req);
    if (!session && path !== "/" && path !== "/style.css")
      return res.writeHead(401).end();
    if (path === "/api/devices") {
      const list = [...agents.values()]
        .filter((a) => a.apps.length && mayView(session, a.id))
        .map(({ id, apps }) => ({ id, label: id, apps }));
      return res
        .writeHead(200, {
          "Content-Type": "application/json",
          "X-Mirror-Auth": "github",
          "X-KiteDock-User": session.owner,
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
  const web = new WebSocketServer({
    noServer: true,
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
    s.session.sockets.delete(s.viewer);
    s.viewer.close(code);
    s.remote?.close();
  }
  function register(ws, id) {
    const agent = { ws, id, apps: [] };
    agents.set(id, agent);
    ws.on("message", (raw, binary) => {
      if (binary || raw.length > 1024) return ws.close(1008);
      try {
        const info = JSON.parse(raw);
        if (!Array.isArray(info) || info.length > labels.size) throw Error();
        const apps = new Map();
        for (const { id, online } of info) {
          if (!labels.has(id) || typeof online !== "boolean") throw Error();
          apps.set(id, {
            id,
            label: labels.get(id),
            online,
            channels: ["dom", "frames"],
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
  function view(viewer, session, agent, app, channel) {
    const key = agent.id + "/" + app;
    if (current.has(key)) finish(current.get(key), 4001);
    const ticket = random(),
      s = { key, ticket, session, agent, viewer };
    streams.set(ticket, s);
    current.set(key, s);
    session.sockets.add(viewer);
    viewer.once("close", () => finish(s));
    s.timer = setTimeout(() => finish(s), 12000);
    agent.ws.send(JSON.stringify({ ticket, app, channel }));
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
    const id = device(req, config);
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
        forward(ws, s.viewer);
        forward(s.viewer, ws);
        ws.once("close", () => finish(s));
      });
    }
    const session = login.session(req);
    const match =
      /^\/mirror\/([a-z0-9_-]{1,40})\/(dsh|codex)\/(dom|frames)$/.exec(req.url);
    if (!session || !match || req.headers.origin !== config.origin)
      return deny();
    if (!mayView(session, match[1])) return deny();
    const agent = agents.get(match[1]);
    if (
      !agent ||
      agent.ws.readyState !== 1 ||
      !agent.apps.some((a) => a.id === match[2])
    )
      return deny();
    accept(web, (ws) => view(ws, session, agent, match[2], match[3]));
  });
  const heartbeat = setInterval(() => {
    login.sweep();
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
  server.on("close", () => clearInterval(heartbeat));
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  relay().listen(8080, "0.0.0.0", () => console.log("KiteDock relay ready"));
