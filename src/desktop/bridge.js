import { operation } from "../../public/editing.js";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export async function target(app) {
  if (app.windows) throw Error("Select a window first");
  return Promise.any(
    app.profiles.map(async (profile) => {
      const {
        urls: [url],
      } = await discover(profile, app.page);
      if (!url) throw Error("No matching application page");
      return url;
    }),
  );
}

// An active debugger can outlive the main window. Don't restart the app
// just because the window is still loading or needs to be reopened.
export async function debuggerStatus(app) {
  const results = await Promise.all(
    app.profiles.map((profile) =>
      discover(profile, app.page).catch(() => null),
    ),
  );
  const debug =
    results.find((result) => result?.urls.length) ?? results.find(Boolean);
  if (debug) {
    const {
      host,
      urls: [url],
    } = debug;
    return url ? { host, url } : { host };
  }
}

export async function discover(profile, pattern) {
  const file = join(
    homedir(),
    "Library/Application Support",
    profile,
    "DevToolsActivePort",
  );
  const [port, browserPath] = (await readFile(file, "utf8"))
    .trim()
    .split(/\r?\n/);
  if (
    !/^[1-9]\d{0,4}$/.test(port) ||
    +port > 65535 ||
    !browserPath?.startsWith("/devtools/browser/")
  )
    throw Error("Invalid port");
  const host = "127.0.0.1:" + port;
  const get = async (path) => {
    const res = await fetch("http://" + host + "/json/" + path, {
      redirect: "error",
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) throw Error("Discovery failed");
    return res.json();
  };
  const [version, pages] = await Promise.all([
    get("version"),
    get("list").catch(() => null),
  ]);
  if (version.webSocketDebuggerUrl !== "ws://" + host + browserPath)
    throw Error("Stale port");
  const urls = (Array.isArray(pages) ? pages : [])
    .filter(
      (p) =>
        p?.type === "page" && pattern.test(p.url) && /^[A-F\d]+$/i.test(p.id),
    )
    .map((p) => "ws://" + host + "/devtools/page/" + p.id);
  return { host, urls };
}

const str = (x, n = 64) => typeof x === "string" && x.length <= n;
const int = (x, max) => Number.isInteger(x) && x >= 0 && x <= max;
// Rebuild the permitted CDP input events. Never proxy arbitrary browser methods.
export function input(m, width, height) {
  if (!m || !width || !height) return;
  if (m.type === "leave")
    return ["Input.dispatchMouseEvent", { type: "mouseMoved", x: -1, y: -1 }];
  if (m.type === "text" && str(m.text, 32768))
    return ["Input.insertText", { text: m.text }];
  if (!int(m.modifiers, 15)) return;
  const { modifiers } = m;
  if (["keyDown", "keyUp"].includes(m.type)) {
    const { type, key, code, vk } = m;
    if (!str(key) || !str(code) || !int(vk, 255)) return;
    const p = {
      type,
      key,
      code,
      modifiers,
      windowsVirtualKeyCode: vk,
      autoRepeat: !!m.repeat,
    };
    if (type === "keyDown" && key === "Enter") p.text = "\r";
    // macOS editing shortcuts need the corresponding Blink edit command.
    // Never accept a command name from the viewer.
    if (type === "keyDown" && (modifiers === 4 || modifiers === 12)) {
      const command = operation(code, modifiers === 12);
      if (command) p.commands = [command];
    }
    return ["Input.dispatchKeyEvent", p];
  }
  const { type, x, y, button, buttons, clickCount, deltaX, deltaY } = m;
  if (![x, y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) return;
  const p = {
    type,
    modifiers,
    x: Math.min(width - 1, x * width),
    y: Math.min(height - 1, y * height),
  };
  if (type === "mouseWheel") {
    if (
      ![deltaX, deltaY].every((v) => Number.isFinite(v) && Math.abs(v) <= 10000)
    )
      return;
    return ["Input.dispatchMouseEvent", { ...p, deltaX, deltaY }];
  }
  if (
    ["mousePressed", "mouseReleased", "mouseMoved"].includes(type) &&
    ["left", "right", "middle", "none"].includes(button) &&
    int(buttons, 7) &&
    int(clickCount, 3)
  ) {
    return ["Input.dispatchMouseEvent", { ...p, button, buttons, clickCount }];
  }
}
