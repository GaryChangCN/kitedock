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
  if (args[0] === "vscode") id = "com.microsoft.VSCode";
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
    !["codex", "dsh", "vscode"].includes(app.id)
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

async function launch(path) {
  await run(
    "/usr/bin/open",
    [
      "-a",
      path,
      "--args",
      "--remote-debugging-address=127.0.0.1",
      "--remote-debugging-port=0",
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
      ? "running (debugging off, save work before restarting from My devices)"
      : "not running (start from My devices)";
  } catch {
    return "debugger unavailable (cannot check macOS app)";
  }
}

// Polling never launches or restarts an application.
export async function appStatus(
  app,
  { lookup = inspect, probe = debuggerStatus } = {},
) {
  const state = await lookup(app);
  if (state.multiple) return "multiple";
  if (!state.path) return "missing";
  if (!state.pid) return "stopped";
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
    const debug = await probe(app);
    if (!debug) return "changed";
    if (debug.url) return "ok";
  }
  if (!active()) return "unavailable";
  await open(state.path);
  const end = Date.now() + timeout;
  do {
    if (!active()) return "unavailable";
    if ((await probe(app))?.url) return "ok";
    await sleep(300);
  } while (Date.now() < end);
  return "failed";
}
