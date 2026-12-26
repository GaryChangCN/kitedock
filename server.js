import http from "node:http";
import { assets } from "./src/relay/assets.js";
import { WebSocketServer } from "ws";
import { connect } from "./src/desktop/session.js";
import { route, catalog } from "./src/desktop/devices.js";
const host = "127.0.0.1:47831";
const files = assets();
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
  const file = files.get(
    req.url === "/"
      ? "/index.html"
      : req.url === "/favicon.ico"
        ? "/favicon.svg"
        : req.url,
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
          : "default-src 'none'; manifest-src 'self'; script-src 'self'; frame-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self' ws://" +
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
