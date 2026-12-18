import test from "node:test";
import assert from "node:assert/strict";
import { input } from "./bridge.js";

test("leaving the mirror only moves the pointer offscreen", () => {
  assert.deepEqual(
    input({ type: "leave", x: 0, y: 0, buttons: 1 }, 1280, 820),
    ["Input.dispatchMouseEvent", { type: "mouseMoved", x: -1, y: -1 }],
  );
});

test("map canvas ratios to CSS pixels, bounded at the right/bottom edges", () => {
  const event = {
    type: "mousePressed",
    x: 0.5,
    y: 1,
    button: "left",
    buttons: 1,
    clickCount: 1,
    modifiers: 0,
  };
  assert.deepEqual(input(event, 1280, 820), [
    "Input.dispatchMouseEvent",
    { ...event, x: 640, y: 819 },
  ]);
  assert.equal(input({ ...event, x: -1 }, 1280, 820), undefined);
  assert.equal(input(event, 0, 0), undefined);
});
test("accept composed text only as plain text", () => {
  assert.deepEqual(
    input({ type: "text", text: "中文", method: "ignored" }, 1, 1),
    ["Input.insertText", { text: "中文" }],
  );
  assert.equal(
    input({ type: "text", text: "x".repeat(32769) }, 1, 1),
    undefined,
  );
});
test("reject arbitrary CDP and invalid controls", () => {
  for (const event of [
    null,
    {},
    { method: "Runtime.evaluate" },
    { type: "keyUp", key: "a", code: "KeyA", vk: 300, modifiers: 0 },
    {
      type: "mouseWheel",
      x: 0,
      y: 0,
      modifiers: 0,
      deltaX: 0,
      deltaY: Infinity,
    },
  ]) {
    assert.equal(input(event, 1280, 820), undefined);
  }
});
