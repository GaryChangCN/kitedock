import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { debuggerStatus } from "./bridge.js";

const run = promisify(execFile);

// Codex can be installed as ChatGPT.app. Use the bundle identity, never
// process-name matching (which could also select a CLI or a helper).
const application = `
ObjC.import("AppKit");
function run(args) {
  const ws = $.NSWorkspace.sharedWorkspace;
  let id = "com.openai.codex";
  if (args[0] === "opencode") id = "ai.opencode.desktop";
  if (args[0] === "antigravity") id = "com.google.antigravity";
  let path;
  if (args[0] === "dsh") {
    path = ws.fullPathForApplication("DeepSeek Harness").js;
    if (!path) return "{}";
    id = $.NSBundle.bundleWithPath(path).bundleIdentifier.js;
  } else {
    path = ws.URLForApplicationWithBundleIdentifier(id).path?.js;
  }
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(id).js;
  if (apps.length > 1) return '{"multiple":true}';
  if (!apps.length) return JSON.stringify({path});
  const app = apps[0];
  const pid = app.processIdentifier;
  path = app.bundleURL.path.js;
  if (args[1] && (String(pid) !== args[1] || !app.terminate))
    throw Error("Cannot quit application");
  return JSON.stringify({path, pid});
}`;

async function inspect(app, quitPid) {
  if (
    process.platform !== "darwin" ||
    !["codex", "dsh", "opencode", "antigravity"].includes(app.id)
  )
    throw Error("Automatic launch requires macOS.");
  const args = ["-l", "JavaScript", "-e", application, app.id];
  if (quitPid) args.push(String(quitPid));
  const { stdout } = await run("/usr/bin/osascript", args, { timeout: 5000 });
  return JSON.parse(stdout);
}

async function quit(app, pid) {
  await inspect(app, pid);
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0); // Check for exit without sending a signal.
    } catch (error) {
      if (error.code === "ESRCH") return;
      throw error;
    }
    await sleep(200);
  }
  throw Error("Quit timed out");
}

async function launch(path, native = false) {
  await run(
    "/usr/bin/open",
    [
      "-a",
      path,
      ...(native
        ? []
        : [
            "--args",
            "--remote-debugging-address=127.0.0.1",
            "--remote-debugging-port=0",
          ]),
    ],
    { timeout: 10000 },
  );
}

export async function localStatus(app) {
  const debug = await debuggerStatus(app);
  if (debug) {
    const status = debug.url ? "ready" : "main window unavailable";
    return `${status} (debugger ${debug.host})`;
  }
  try {
    const state = await inspect(app);
    if (state.multiple) return "multiple instances running";
    if (!state.path) return "not installed";
    return state.pid
      ? `running (debugger unavailable, kitedock control ${app.id} will restart it)`
      : `not running (kitedock control ${app.id} will launch it)`;
  } catch {
    return "debugger unavailable (cannot check macOS app)";
  }
}

// Foreground CLI commands explicitly opt into restarting without a browser prompt.
export async function prepareApp(
  app,
  {
    probe = debuggerStatus,
    lookup = inspect,
    stop = quit,
    open = launch,
    log = console.log,
    timeout = 20000,
  } = {},
) {
  let debug = await probe(app);
  if (debug?.url) return debug.host;
  const state = await lookup(app).catch(() => {
    throw Error("Cannot inspect application. Check the macOS installation.");
  });
  if (state.multiple) throw Error("Keep only one instance running and retry.");
  if (!state.path)
    throw Error("Application not found. Install the desktop app first.");
  if (state.pid && !debug) {
    // Allow a just-started process to publish its DevToolsActivePort file.
    await sleep(500);
    debug = await probe(app);
    if (debug?.url) return debug.host;
    if (!debug) {
      log(app.label + " is running without a debugger. Restarting…");
      await stop(app, state.pid).catch(() => {
        throw Error(
          "Could not quit normally. Check for save prompts and retry.",
        );
      });
    }
  }
  log(
    debug
      ? "Opening " + app.label + " window…"
      : "Starting " + app.label + " with local debugging…",
  );
  await open(state.path).catch(() => {
    throw Error(
      "Could not open the desktop app. Check the macOS installation.",
    );
  });
  const deadline = Date.now() + timeout;
  do {
    debug = await probe(app);
    if (debug?.url) return debug.host;
    await sleep(250);
  } while (Date.now() < deadline);
  throw Error(
    debug
      ? "Debugger active at " + debug.host + ". Open the main window and retry."
      : "Local debugger did not start. Check the app and run kitedock status.",
  );
}

// Polling never launches applications or requests capture permissions.
export async function appStatus(
  app,
  enabled,
  { lookup = inspect, probe = debuggerStatus, resolve } = {},
) {
  const state = await lookup(app);
  if (state.multiple) return "multiple";
  if (!state.path) return "missing";
  if (!state.pid) return "stopped";
  if (app.native) {
    if (!enabled) return "running";
    return resolve(app).then(
      () => "ready",
      () => "permission",
    );
  }
  const debug = await probe(app);
  return !debug ? "debugOff" : debug.url ? "ready" : "window";
}

// Only the explicit restart operation can quit a process. Re-check locally
// even if the panel just reported that the application was stopped.
export async function activate(
  app,
  action,
  {
    lookup = inspect,
    stop = quit,
    open = launch,
    probe = debuggerStatus,
    timeout = 20000,
    active = () => true,
  } = {},
) {
  const state = await lookup(app);
  if (!state.path || state.multiple || !active()) return "unavailable";
  if (state.pid && action === "restart") {
    await stop(app, state.pid);
  } else if (state.pid) {
    if (app.native) return "ok";
    const debug = await probe(app);
    if (!debug) return "changed";
    if (debug.url) return "ok";
  }
  if (!active()) return "unavailable";
  await open(state.path, !!app.native);
  const end = Date.now() + timeout;
  do {
    if (!active()) return "unavailable";
    if (app.native ? (await lookup(app)).pid : (await probe(app))?.url)
      return "ok";
    await sleep(300);
  } while (Date.now() < end);
  return "failed";
}
