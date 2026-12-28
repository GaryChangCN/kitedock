import { readFileSync } from "node:fs";

// The browser can fetch install metadata without session cookies.
export const publicAssets = [
  "style.css",
  "theme.js",
  "favicon.svg",
  "install.js",
  "manifest.webmanifest",
  "icon-192.png",
  "icon-512.png",
  "icon-maskable.png",
  "apple-touch-icon.png",
];
const viewer = [
  ...publicAssets,
  "index.html",
  "app.js",
  "stream.js",
  "board.js",
  "viewport.js",
  "layout.js",
  "workspace.js",
  "activity.js",
  "keyboard.js",
  "editing.js",
  "picker.js",
  "controls.js",
  "setup.js",
  "network.js",
  "apps.js",
  "latency.js",
  "frame.html",
  "dom.js",
  "images.js",
  "renderer.js",
  "codex.png",
  "dsh.svg",
];
const management = ["login.html", "invite.html", "devices.html", "manage.js"];

export function assets({ relay = false } = {}) {
  return new Map(
    (relay ? [...viewer, ...management] : viewer).map((name) => [
      "/" + name,
      [
        readFileSync(new URL("../../public/" + name, import.meta.url)),
        {
          html: "text/html",
          css: "text/css",
          js: "text/javascript",
          svg: "image/svg+xml",
          png: "image/png",
          webmanifest: "application/manifest+json",
        }[name.split(".").pop()],
      ],
    ]),
  );
}
