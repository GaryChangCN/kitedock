import test from "node:test";
import assert from "node:assert/strict";
import { magnify } from "./public/board.js";
import { savedTabs, restoreTabs } from "./public/workspace.js";
import { clipboardPreview } from "./clipboard.js";

test("zoom follows the pointer or pinch center without bounds on translation", () => {
  const start = { x: 12, y: -15, scale: 1 };
  const point = { x: -45, y: 40 };
  const displaced = { x: 40000, y: -10000 };
  for (const ratio of [0, 0.7, 1, 2, 15]) {
    const next = magnify(start, point, displaced, ratio);
    assert.equal(next.scale, Math.min(12, Math.max(0.1, ratio)));
    for (const axis of ["x", "y"])
      assert.ok(
        Math.abs(
          (displaced[axis] - next[axis]) / next.scale -
            (point[axis] - start[axis]),
        ) < 1e-8,
      );
  }
});

test("tab restore validates routes, keeps offline targets and drops private fields", () => {
  const devices = [
    { id: "mac", label: "New label", offline: true },
    { id: "home", label: "Home" },
  ];
  const entry = { host: "mac", app: "codex", mode: "dom" };
  const raw = JSON.stringify([
    entry,
    { ...entry, mode: "frames", deviceName: "old", draft: "secret" },
    { ...entry, host: "home" },
    null,
    { ...entry, host: "removed" },
    { ...entry, app: "opencode" },
    { ...entry, mode: "invalid" },
  ]);
  const tabs = restoreTabs(raw, devices);
  assert.deepEqual([...tabs.keys()], ["mac/codex", "home/codex"]);
  assert.equal(tabs.get("mac/codex").deviceName, "New label");
  tabs.get("mac/codex").clipboard = "sensitive";
  assert.deepEqual(JSON.parse(savedTabs(tabs)), [
    { ...entry, mode: "frames" },
    { ...entry, host: "home" },
  ]);
  for (const broken of ["{", "null", "{}"])
    assert.equal(restoreTabs(broken, devices).size, 0);
});

test("preview reads only on explicit requests and drops late results after disconnect", async () => {
  const responses = [];
  const client = { readyState: 1, send: (s) => responses.push(JSON.parse(s)) };
  let active = true,
    calls = 0;
  const preview = clipboardPreview(
    client,
    () => active,
    async () => {
      calls++;
      return "你好\n✓";
    },
  );
  for (const id of [0, "1", -1]) await preview(id);
  assert.equal(calls, 0);
  await Promise.all([preview(1), preview(2)]);
  const pending = preview(3);
  active = false;
  await pending;
  await preview(4);
  assert.equal(calls, 2);
  assert.deepEqual(responses, [{ type: "clipboard", id: 1, text: "你好\n✓" }]);
});

test("failed or oversized clipboard reads expose no partial content", async () => {
  const responses = [];
  const client = { readyState: 1, send: (s) => responses.push(JSON.parse(s)) };
  await clipboardPreview(
    client,
    () => true,
    async () => "a".repeat(32769),
  )(1);
  await clipboardPreview(
    client,
    () => true,
    async () => {
      throw Error("sensitive");
    },
  )(2);
  assert.deepEqual(responses, [
    { type: "clipboard", id: 1, error: "large" },
    { type: "clipboard", id: 2, error: "failed" },
  ]);
});
