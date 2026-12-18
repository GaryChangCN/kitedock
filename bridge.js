import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export async function target(app) {
  return Promise.any(
    app.profiles.map((profile) => discover(profile, app.page)),
  );
}
async function discover(profile, pattern) {
  const file = join(
    homedir(),
    "Library/Application Support",
    profile,
    "DevToolsActivePort",
  );
  const [port, browserPath] = (await readFile(file, "utf8"))
    .trim()
    .split(/\r?\n/);
  if (!/^\d{1,5}$/.test(port)) throw Error("Invalid port");
  const host = "127.0.0.1:" + port;
  const get = async (path) => {
    const res = await fetch("http://" + host + "/json/" + path, {
      redirect: "error",
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) throw Error("Discovery failed");
    return res.json();
  };
  const [version, pages] = await Promise.all([get("version"), get("list")]);
  if (version.webSocketDebuggerUrl !== "ws://" + host + browserPath)
    throw Error("Stale port");
  const page = pages.find((p) => p.type === "page" && pattern.test(p.url));
  if (!page || !/^[A-F\d]+$/i.test(page.id))
    throw Error("No matching application page");
  return "ws://" + host + "/devtools/page/" + page.id;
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
