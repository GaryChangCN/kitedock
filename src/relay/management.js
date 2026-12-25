import { isCodeWindow } from "../../public/apps.js";
import { random } from "./auth.js";
import {
  confirmedAction,
  validAction,
  results,
  states,
} from "../shared/management.js";

// The relay needs only the opaque window key and a short project label.
// Drop any extra fields, in particular debugger URLs and full titles.
export function readWindows(windows) {
  if (!Array.isArray(windows) || !windows.length || windows.length > 32)
    throw Error("Invalid window list");
  const seen = new Set();
  return windows.map(({ id, label }) => {
    if (
      !isCodeWindow(id) ||
      seen.has(id) ||
      typeof label !== "string" ||
      !label.startsWith("VS Code · ") ||
      label.length > 64 ||
      /[\/\\\p{C}]/u.test(label)
    )
      throw Error("Invalid window");
    seen.add(id);
    return { id, label };
  });
}

export function readStatus(row) {
  const { state, enabled, version, online } = row;
  if (state === undefined) return {};
  if (
    !states.has(state) ||
    typeof enabled !== "boolean" ||
    online !== (enabled && state === "ready") ||
    typeof version !== "string" ||
    !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(version)
  )
    throw Error("Invalid status");
  return { state, enabled, version };
}

// Never queue an operation for a reconnect. Bind the reply to this exact socket.
export function dispatch(agent, app, action, confirmed, send) {
  if (!validAction(app, action) || (confirmedAction(action) && !confirmed))
    return send(400);
  if (!agent || agent.ws.readyState !== 1)
    return send(409, { result: "offline" });
  if (!agent.apps.some((a) => a.state && (a.id === app || app === "service")))
    return send(409, { result: "unavailable" });
  if (agent.pending) return send(409, { result: "busy" });
  const request = random();
  const finish = (status, result) => {
    if (agent.pending?.request !== request) return;
    clearTimeout(timer);
    delete agent.pending;
    send(status, { result });
  };
  const timer = setTimeout(() => finish(504, "timeout"), 145000);
  agent.pending = {
    request,
    cancel: () => finish(503, "offline"),
    reply: (result) => {
      if (!results.has(result)) throw Error("Invalid result");
      finish(200, result);
    },
  };
  agent.ws.send(
    JSON.stringify({ type: "manage", app, action, confirmed, request }),
    (err) => {
      if (err) finish(503, "offline");
    },
  );
}
