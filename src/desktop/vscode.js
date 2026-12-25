import { WebSocket } from "ws";
import { discover } from "./bridge.js";
import { createHash } from "node:crypto";

// Window titles often include filenames and can be completely customized.
// Read just the workspace basename in the workbench. Never return the path.
const workspaceName = `(() => {
  const workspace = window.vscode?.context?.configuration()?.workspace;
  const path = (workspace?.uri ?? workspace?.configPath)?.path;
  return path?.split("/").pop()?.replace(/\\.code-workspace$/, "");
})()`;
function project(url) {
  return new Promise((resolve) => {
    const socket = new WebSocket(url, { handshakeTimeout: 1000 });
    const finish = (name) => {
      clearTimeout(timer);
      resolve(name);
      socket.terminate();
    };
    const timer = setTimeout(() => finish(), 1500);
    socket.on("error", () => finish());
    socket.once("close", () => finish());
    socket.once("open", () =>
      socket.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: { expression: workspaceName, returnByValue: true },
        }),
      ),
    );
    socket.on("message", (raw) => {
      try {
        const response = JSON.parse(raw);
        if (response.id === 1) finish(response.result?.result?.value);
      } catch {
        finish();
      }
    });
  });
}

async function workbenches(app) {
  const { urls } = await discover(app.profiles[0], app.page);
  return urls
    .map((url) => ({
      id:
        "vscode-" + createHash("sha256").update(url).digest("hex").slice(0, 16),
      url,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export async function codeWindows(app) {
  const windows = (await workbenches(app)).slice(0, 32);
  const names = await Promise.all(windows.map(({ url }) => project(url)));
  return windows.map(({ id }, index) => {
    const name = names[index];
    const title =
      typeof name === "string" &&
      !/[\/\\\p{C}]/u.test(name) &&
      name.trim().slice(0, 48).toWellFormed();
    const label = title
      ? title +
        (names.filter((n) => n === name).length > 1 ? " · " + (index + 1) : "")
      : "窗口 " + (index + 1);
    return { id, label: "VS Code · " + label };
  });
}

export async function codeTarget(app, id) {
  const window = (await workbenches(app)).find((w) => w.id === id);
  if (!window) throw Error("VS Code window unavailable");
  return window.url;
}

export const workbench =
  /^vscode-file:\/\/vscode-app\/[^?#]+\/vs\/code\/electron-browser\/workbench\/workbench\.html(?:[?#]|$)/;

// Runs in the isolated workbench world. The sandboxed viewer cannot resolve
// vscode-file: URLs. Only include the two built-in UI fonts, never CSS URLs
// supplied by extensions, the workspace or the viewer.
export async function workbenchFonts() {
  const fonts = [
    ["codicon", "../../../../media/codicon.ttf", "ttf"],
    ["seti", "../../../../../extensions/theme-seti/icons/seti.woff", "woff"],
  ];
  const styles = await Promise.all(
    fonts.map(async ([family, path, type]) => {
      try {
        const response = await fetch(new URL(path, location.href), {
          redirect: "error",
          signal: AbortSignal.timeout(1000),
        });
        if (!response.ok) return;
        const data = new Uint8Array(await response.arrayBuffer());
        if (!data.length || data.length > 512 * 1024) return;
        let bytes = "";
        for (let i = 0; i < data.length; i += 8192)
          bytes += String.fromCharCode(...data.subarray(i, i + 8192));
        return (
          "@font-face{font-family:" +
          family +
          ";src:url(data:font/" +
          type +
          ";base64," +
          btoa(bytes) +
          ")}"
        );
      } catch {
        return "";
      }
    }),
  );
  return styles.join("\n");
}
