import { readFileSync } from "node:fs";

const viewer = [
  "index.html",
  "app.js",
  "stream.js",
  "board.js",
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
        }[name.split(".").pop()],
      ],
    ]),
  );
}
