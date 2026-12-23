import { applications } from "../../public/apps.js";

export const states = new Set([
  "checking",
  "missing",
  "stopped",
  "debugOff",
  "window",
  "multiple",
  "ready",
  "running",
  "permission",
  "unknown",
]);
export const results = new Set([
  "ok",
  "busy",
  "changed",
  "failed",
  "unavailable",
  "permission",
  "restarting",
  "current",
  "updated",
  "updateFailed",
]);
export function validAction(app, action) {
  return app === "service"
    ? ["restart", "update"].includes(action)
    : applications.has(app) && ["start", "stop", "restart"].includes(action);
}
export const confirmedAction = (action) =>
  ["restart", "update"].includes(action);
