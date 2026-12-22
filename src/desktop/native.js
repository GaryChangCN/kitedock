import { execFile, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { clipboardPreview } from "./clipboard.js";
import { input } from "./bridge.js";
import { frameQueue } from "./frames.js";
import { applications } from "../../public/apps.js";

const run = promisify(execFile);
let build;
async function compile() {
  const folder = mkdtempSync(join(tmpdir(), "kitedock-"));
  const clean = () => rmSync(folder, { recursive: true, force: true });
  process.once("exit", clean);
  const executable = join(folder, "KiteDockWindow");
  const source = fileURLToPath(
    new URL("./NativeWindow.swift", import.meta.url),
  );
  try {
    await run(
      "/usr/bin/swiftc",
      ["-parse-as-library", source, "-o", executable],
      {
        timeout: 90000,
      },
    );
    return executable;
  } catch (error) {
    process.off("exit", clean);
    clean();
    throw error;
  }
}

const warnings = new Map();
export async function nativeTarget({ id }) {
  const app = applications.get(id);
  if (process.platform !== "darwin" || !app?.native) throw Error("Unavailable");
  // Avoid invoking developer tools on machines without either app running.
  await run("/usr/bin/pgrep", ["-x", app.label], { timeout: 2000 });
  try {
    // Share one build between applications, but let a later probe recover
    // after a temporary compiler error or installation of developer tools.
    build ??= compile().catch((error) => {
      build = undefined;
      throw error;
    });
    const executable = await build;
    const { stdout } = await run(executable, [id, "probe"], { timeout: 10000 });
    const identity = stdout.trim();
    if (!/^\d+:\d+$/.test(identity)) throw Error("Invalid window");
    warnings.delete(id);
    return { native: true, executable, id, identity };
  } catch (error) {
    const message = error.killed
      ? "Window discovery timed out. Keep one window visible."
      : error.stderr?.trim().split("\n")[0] ||
        "Check macOS 14+ and Xcode Command Line Tools.";
    if (warnings.get(id) !== message) console.error(app.label + ": " + message);
    warnings.set(id, message);
    throw error;
  }
}

// The helper emits a bounded ASCII header followed by exactly one PNG.
export async function readFrames(stream, receive) {
  let header = "",
    pixels,
    width,
    height,
    offset;
  for await (const bytes of stream) {
    let from = 0;
    while (from < bytes.length) {
      if (!pixels) {
        const end = bytes.indexOf(10, from);
        header += bytes.toString("latin1", from, end < 0 ? bytes.length : end);
        if (header.length > 32) throw Error("Invalid frame header");
        if (end < 0) break;
        if (!/^\d{1,5} \d{1,5} \d{1,8}$/.test(header))
          throw Error("Invalid frame");
        const [w, h, length] = header.split(" ").map(Number);
        if (!w || !h || !length || length > 16 * 1024 * 1024)
          throw Error("Invalid frame size");
        width = w;
        height = h;
        header = "";
        pixels = Buffer.allocUnsafe(length);
        offset = 0;
        from = end + 1;
      }
      const copied = bytes.copy(pixels, offset, from);
      offset += copied;
      from += copied;
      if (offset === pixels.length) {
        receive(pixels, width, height);
        pixels = null;
      }
    }
  }
  if (pixels || header) throw Error("Truncated frame");
}

export function nativeSession(client, target, modern, active) {
  const { executable, id, identity } = target;
  const child = spawn(executable, [id, identity], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  let width, height;
  const video = frameQueue(
    client,
    modern,
    (w, h) => {
      width = w;
      height = h;
    },
    false,
  );
  let stopped = false;
  const preview = clipboardPreview(
    client,
    () => modern && !stopped && active(),
  );
  const stop = () => {
    if (stopped) return;
    stopped = true;
    child.kill();
    video.close();
    client.close(4010, "Application disconnected");
  };
  child.once("error", stop);
  child.stdin.once("error", stop);
  client.once("close", stop);
  readFrames(child.stdout, (bytes, w, h) =>
    video.push(bytes, w, h, false),
  ).then(stop, stop);
  client.on("message", (raw, binary) => {
    if (
      binary ||
      stopped ||
      !active() ||
      child.killed ||
      client.readyState !== 1
    )
      return;
    let event;
    try {
      event = JSON.parse(raw);
    } catch {
      return;
    }
    if (
      event?.type === "ping" &&
      Number.isSafeInteger(event.id) &&
      event.id > 0
    )
      return client.send(JSON.stringify({ type: "pong", id: event.id }));
    if (event?.type === "clipboard" && width && height)
      return preview(event.id);
    if (event?.type === "ack") return video.ack(event.seq);
    const cmd = input(event, width, height);
    if (!cmd || event.type === "leave") return;
    if (child.stdin.writableLength > 131072) return stop();
    child.stdin.write(JSON.stringify({ ...cmd[1], type: event.type }) + "\n");
  });
}
