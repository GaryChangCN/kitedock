import { hostname } from "node:os";
import { target } from "./bridge.js";

import { codeTarget, codeWindows, workbench } from "./vscode.js";
import { applications, appId, castApps } from "../../public/apps.js";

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
      {
        id: "vscode",
        ...applications.get("vscode"),
        profiles: ["Code"],
        page: workbench,
        windows: codeWindows,
      },
    ],
    resolve: (app, id) => (app.windows ? codeTarget(app, id) : target(app)),
  },
];
export const channels = ["dom", "frames"];
export function route(path, hosts = devices) {
  const match = /^\/mirror\/([\w-]+)\/([\w-]+)\/([\w-]+)$/.exec(path);
  if (!match) return;
  const host = hosts.find((h) => h.id === match[1]);
  const app = host?.apps.find((a) => a.id === appId(match[2]));
  if (
    !app ||
    match[2] === "vscode" ||
    !(app.channels ?? channels).includes(match[3])
  )
    return;
  return {
    key: host.id + "/" + match[2],
    channel: match[3],
    open: () => host.resolve(app, match[2]),
  };
}
export function catalog(hosts = devices) {
  return Promise.all(
    hosts.map(async (host) => ({
      id: host.id,
      label: host.label,
      apps: castApps(
        await Promise.all(
          host.apps.map(async (app) => {
            const windows = await app.windows?.(app).catch(() => []);
            return {
              id: app.id,
              label: app.label,
              channels: app.channels ?? channels,
              windows,
              online: windows
                ? windows.length > 0
                : await host.resolve(app).then(
                    () => true,
                    () => false,
                  ),
            };
          }),
        ),
      ),
    })),
  );
}
