import http from "node:http";
import { readFileSync } from "node:fs";
import { WebSocketServer } from "ws";
import { connect } from "./session.js";
import { route, catalog } from "./devices.js";
const host = "127.0.0.1:47831";
const assets = new Map(
  [
    ["/", "index.html", "text/html"],
    ["/renderer.js", "renderer.js", "text/javascript"],
    ["/dom.js", "dom.js", "text/javascript"],
    ["/images.js", "images.js", "text/javascript"],
    ["/frame.html", "frame.html", "text/html"],
    ["/apps.js", "apps.js", "text/javascript"],
    ["/setup.js", "setup.js", "text/javascript"],
    ["/picker.js", "picker.js", "text/javascript"],
    ["/latency.js", "latency.js", "text/javascript"],
    ["/editing.js", "editing.js", "text/javascript"],
    ["/keyboard.js", "keyboard.js", "text/javascript"],
    ["/app.js", "app.js", "text/javascript"],
    ["/stream.js", "stream.js", "text/javascript"],
    ["/board.js", "board.js", "text/javascript"],
    ["/workspace.js", "workspace.js", "text/javascript"],
    ["/activity.js", "activity.js", "text/javascript"],
    ["/theme.js", "theme.js", "text/javascript"],
    ["/codex.png", "codex.png", "image/png"],
    ["/dsh.svg", "dsh.svg", "image/svg+xml"],
    ["/opencode.svg", "opencode.svg", "image/svg+xml"],
    ["/opencode-dark.svg", "opencode-dark.svg", "image/svg+xml"],
    ["/favicon.svg", "favicon.svg", "image/svg+xml"],
    ["/style.css", "style.css", "text/css"],
  ].map(([path, name, type]) => [
    path,
    [readFileSync(new URL("./public/" + name, import.meta.url)), type],
  ]),
);
const server = http.createServer((req, res) => {
  if (
    req.headers.host === host &&
    req.method === "GET" &&
    ["/api/devices", "/api/devices?offline=1"].includes(req.url)
  ) {
    catalog()
      .then((data) =>
        res
          .writeHead(200, {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
            "Cross-Origin-Resource-Policy": "same-origin",
          })
          .end(JSON.stringify(data)),
      )
      .catch(() => res.writeHead(503).end());
    return;
  }
  const file = assets.get(
    req.url === "/favicon.ico" ? "/favicon.svg" : req.url,
  );
  if (req.headers.host !== host || !file || req.method !== "GET")
    return res.writeHead(404).end();
  res
    .writeHead(200, {
      "Content-Type": file[1] + "; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        req.url === "/frame.html"
          ? "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-same-origin"
          : "default-src 'none'; script-src 'self'; frame-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self' ws://" +
            host +
            "; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    })
    .end(file[0]);
});
const wss = new WebSocketServer({
  noServer: true,
  maxPayload: 131072,
  perMessageDeflate: false,
});
server.on("upgrade", (req, socket, head) => {
  const dest = route(req.url);
  if (
    req.headers.host !== host ||
    req.headers.origin !== "http://" + host ||
    !dest
  ) {
    return socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
  }
  wss.handleUpgrade(req, socket, head, (client) => connect(client, dest));
});

server.listen(47831, "127.0.0.1", () =>
  console.log("KiteDock  http://" + host),
);
