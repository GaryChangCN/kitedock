import { hostname } from "node:os";
import { target } from "./bridge.js";

import { applications } from "../../public/apps.js";
import { nativeTarget } from "./native.js";

// Hosts own their app lists. Only server-registered routes can be opened.
export const devices = [
  {
    id: "local",
    label: hostname().replace(/\.local$/, "") || "本机",
    apps: [
      {
        id: "dsh",
        ...applications.get("dsh"),
        profiles: ["@deepseek-ai/dsh-desktop"],
        page: /^dsh-app:\/\/app\//,
      },
      {
        id: "codex",
        ...applications.get("codex"),
        profiles: ["Codex", "ChatGPT", "Codex/web/Codex"],
        page: /^app:\/\/-\/(?:index\.html)?(?:[?#]|$)/,
      },
      ...[...applications].filter(([, app]) => app.native)
        .map(([id, app]) => ({ id, ...app })),
    ],
    resolve: (app) => app.native ? nativeTarget(app) : target(app),
  },
];
export const channels = ["dom", "frames"];
export function route(path, hosts = devices) {
  const match = /^\/mirror\/([\w-]+)\/([\w-]+)\/([\w-]+)$/.exec(path);
  if (!match) return;
  const host = hosts.find((h) => h.id === match[1]);
  const app = host?.apps.find((a) => a.id === match[2]);
  if (!app || !(app.channels ?? channels).includes(match[3])) return;
  return {
    key: host.id + "/" + app.id,
    channel: match[3],
    open: () => host.resolve(app),
  };
}
export function catalog(hosts = devices) {
  return Promise.all(
    hosts.map(async (host) => ({
      id: host.id,
      label: host.label,
      apps: await Promise.all(
        host.apps.map(async (app) => ({
          id: app.id,
          label: app.label,
          channels: app.channels ?? channels,
          online: await host.resolve(app).then(
            () => true,
            () => false,
          ),
        })),
      ),
    })),
  );
}
