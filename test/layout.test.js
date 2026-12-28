import test from "node:test";
import assert from "node:assert/strict";
import { dragCell, centerCells, readLayout } from "../public/layout.js";
import { boundedSize, viewportSize } from "../public/viewport.js";

test("custom and adaptive viewports stay within desktop limits", () => {
  for (const size of [
    null,
    [],
    { width: 500, height: 200 },
    { width: 3840, height: 3840 },
    { width: 600.1, height: 300 },
    { width: "1000", height: 500 },
  ])
    assert.equal(viewportSize(size), undefined);
  for (const [w, h] of [
    [215, 155],
    [5120, 2880],
    [430, 900],
    [900, 430],
    [3840, 3840],
  ]) {
    const size = boundedSize(w, h);
    assert.deepEqual(viewportSize(size), size);
  }
});

test("title dragging snaps in either axis, resizing preserves opposite edges", () => {
  const c = { x: 10, y: 30, width: 250, height: 200 };
  const other = { ...c, x: 400, y: 400 };
  assert.deepEqual(dragCell(c, null, 139, 143, [other], 6), {
    ...c,
    x: 150,
    y: 170,
  });
  assert.deepEqual(dragCell(c, null, 139, 143, [other], 0), {
    ...c,
    x: 149,
    y: 173,
  });
  for (const edge of ["n", "s", "e", "w", "nw", "ne", "se", "sw"]) {
    const next = dragCell(c, edge, -50, 25, [], 6);
    if (edge.includes("w")) assert.equal(next.x + next.width, c.x + c.width);
    else assert.equal(next.x, c.x);
    if (edge.includes("n")) assert.equal(next.y + next.height, c.y + c.height);
    else assert.equal(next.y, c.y);
    assert.ok(next.width > 0 && next.height > 0);
  }
});

test("restored layout filters unknown targets and untrusted geometry; focus fits title and content", () => {
  const cell = { x: -240, y: 50, width: 600, height: 350 };
  const ids = new Set(["pc/codex", "pc/dsh"]);
  const saved = readLayout(
    JSON.stringify({
      resume: "other",
      camera: { scale: 99, x: 0, y: 0 },
      cells: [
        { id: "pc/codex", ...cell, title: "private" },
        { id: "pc/dsh", ...cell, width: -5 },
        { id: "stale", ...cell },
      ],
    }),
    ids,
  );
  assert.equal(saved.camera, null);
  assert.equal(saved.resume, null);
  assert.deepEqual([...saved.cells], [["pc/codex", cell]]);
  assert.equal(readLayout("{", ids).cells.size, 0);
  const { x, y, scale } = centerCells([cell], 1200, 760);
  assert.equal(scale, 2);
  assert.equal(x + cell.x * scale, -600);
  assert.equal(y + (cell.y - 26) * scale, -406);
});
