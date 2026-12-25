import test from "node:test";
import assert from "node:assert/strict";
import { boardGrid, magnify } from "../public/board.js";
import {
  savedTabs,
  restoreTabs,
  tabStorage,
  forgetStoredDevice,
} from "../public/workspace.js";
import { clipboardPreview } from "../src/desktop/clipboard.js";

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

test("board fits all windows side by side on desktop and stacks them on mobile", () => {
  const screens = (n) =>
    Array.from({ length: n }, () => ({ width: 1280, height: 800 }));
  assert.equal(boardGrid(1400, 760, screens(2)).columns, 2);
  assert.equal(boardGrid(350, 650, screens(2)).columns, 1);
  assert.equal(boardGrid(1400, 760, screens(4)).columns, 2);
  for (const [w, h] of [
    [350, 650],
    [1400, 760],
    [650, 300],
  ]) {
    for (let n = 2; n <= 6; n++) {
      const { width, height, cells } = boardGrid(w, h, screens(n));
      assert.ok(width <= w && height <= h);
      assert.equal(cells.length, n);
      for (const cell of cells) {
        assert.ok(cell.x >= -1e-6 && cell.x + cell.width <= width + 1e-6);
        assert.ok(cell.y >= 0 && cell.y + cell.height + 30 <= height);
      }
    }
  }
});

test("board uses source aspect ratios and centers incomplete rows after resizing", () => {
  const windows = [
    { width: 872, height: 660 },
    { width: 1080, height: 686 },
    { width: 420, height: 780 },
  ];
  for (const [w, h] of [
    [1212, 626],
    [358, 620],
    [880, 360],
  ]) {
    const { cells, width, height } = boardGrid(w, h, windows);
    assert.ok(width <= w + 1e-6 && height <= h);
    for (const [i, cell] of cells.entries()) {
      assert.ok(
        Math.abs(
          cell.width / cell.height - windows[i].width / windows[i].height,
        ) < 1e-6,
      );
      for (const prior of cells.slice(0, i)) {
        assert.ok(
          prior.x + prior.width + 12 <= cell.x + 1e-6 ||
            prior.y + prior.height + 42 <= cell.y,
        );
      }
    }
    const last = cells.at(-1);
    if (last.y !== cells.at(-2).y)
      assert.ok(Math.abs(2 * last.x + last.width - width) < 1e-6);
  }
  const pending = boardGrid(1212, 626, [windows[0], {}]);
  const loaded = boardGrid(1212, 626, windows.slice(0, 2));
  assert.notEqual(pending.cells[1].width, loaded.cells[1].width);
  assert.ok(loaded.cells[0].width < loaded.cells[1].width);
});

test("removing an offline device in management preserves other desktops and accounts", () => {
  const entries = [
    { host: "old", app: "codex", mode: "dom" },
    { host: "other", app: "dsh", mode: "frames" },
    { host: "old", app: "dsh", mode: "dom" },
  ];
  const stored = new Map([
    [tabStorage("a"), JSON.stringify(entries)],
    [tabStorage("b"), JSON.stringify(entries)],
    ["mirror.host", "other"],
    ["mirror.app.old", "codex"],
    ["mirror.app.other", "dsh"],
  ]);
  const localStorage = {
    getItem: (k) => stored.get(k),
    setItem: (k, v) => stored.set(k, v),
    removeItem: (k) => stored.delete(k),
  };
  forgetStoredDevice("a", "old", { localStorage });
  assert.deepEqual(JSON.parse(stored.get(tabStorage("a"))), [entries[1]]);
  assert.deepEqual(JSON.parse(stored.get(tabStorage("b"))), entries);
  assert.equal(stored.get("mirror.host"), "other");
  assert.equal(stored.get("mirror.app.other"), "dsh");
  assert.equal(stored.has("mirror.app.old"), false);
});

test("VS Code tabs persist live window keys without workspace names and never reuse a closed window", () => {
  const [a, b] = ["a", "b"].map((k) => ({
    id: "vscode-" + k.repeat(16),
    label: "VS Code · project-" + k,
  }));
  const raw = JSON.stringify(
    [a, b].map(({ id }) => ({ host: "mac", app: id, mode: "dom" })),
  );
  const devices = [{ id: "mac", label: "Mac", apps: [b, a] }];
  const tabs = restoreTabs(raw, devices);
  assert.deepEqual(
    [...tabs.values()].map((t) => t.appName),
    [a.label, b.label],
  );
  assert.equal(savedTabs(tabs), raw);
  devices[0].apps.pop();
  assert.deepEqual([...restoreTabs(raw, devices).keys()], ["mac/" + b.id]);
});
