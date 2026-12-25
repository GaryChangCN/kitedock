import { runInNewContext } from "node:vm";
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import { domStream, observeDocument } from "../src/desktop/dom-stream.js";

test("paused DOM preserves an in-flight patch, resumes without another snapshot and expires", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const cdp = new EventEmitter(),
    client = new EventEmitter();
  const sent = [],
    reads = [],
    closes = [];
  client.send = (data) => sent.push(JSON.parse(data));
  client.close = (code) => closes.push(code);
  client.bufferedAmount = 0;
  let inFlight,
    snapshots = 0;
  cdp.send = (data) => {
    const { id, method, params } = JSON.parse(data);
    const reply = (result) =>
      cdp.emit("message", JSON.stringify({ id, result }));
    if (method === "Page.getFrameTree")
      return reply({ frameTree: { frame: { id: "page" } } });
    if (method === "Page.createIsolatedWorld")
      return reply({ executionContextId: 1 });
    if (method === "Runtime.evaluate") {
      snapshots++;
      return reply({ result: { objectId: "obj" } });
    }
    if (!params.functionDeclaration.includes("this.read")) return reply({});
    reads.push(params.arguments[0].value);
    const patch = (value) =>
      reply({
        result: { value: { type: "dom", width: 400, height: 300, ...value } },
      });
    if (reads.length === 1) patch({ root: 1, rows: [] });
    else if (reads.length === 2)
      inFlight = () => patch({ rows: [[2, "#", "before"]] });
    else patch({ rows: [[2, "#", "after"]] });
  };
  const capture = domStream(cdp, client, () => {});
  t.after(() => capture.stop());
  await flush();
  assert.equal(sent[0].canPause, true);
  t.mock.timers.tick(65);
  capture.pause();
  inFlight();
  await flush();
  t.mock.timers.tick(60000);
  assert.equal(sent.length, 1);
  assert.deepEqual(reads, [false, false]);
  capture.wake(23);
  await flush();
  assert.equal(snapshots, 1);
  assert.deepEqual(
    sent.slice(1).map((p) => p.rows[0][2]),
    ["before", "after"],
  );
  assert.equal(sent[2].resumed, 23);
  assert.equal(sent[2].root, undefined);
  assert.deepEqual(reads, [false, false, true]);
  capture.pause();
  await flush();
  t.mock.timers.tick(89999);
  assert.deepEqual(closes, []);
  t.mock.timers.tick(1);
  assert.deepEqual(closes, [4008]);
});

test("preview capture only uses visible host rectangles, deduplicates and stops when paused", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const cdp = new EventEmitter(),
    client = new EventEmitter(),
    sent = [],
    clips = [];
  client.bufferedAmount = 0;
  client.send = (p) => sent.push(p);
  client.close = () => assert.fail("unexpected disconnect");
  let first = true;
  cdp.send = (data) => {
    const { id, method, params } = JSON.parse(data);
    const reply = (result) =>
      cdp.emit("message", JSON.stringify({ id, result }));
    if (method === "Page.getFrameTree")
      return reply({ frameTree: { frame: { id: "main" } } });
    if (method === "Page.createIsolatedWorld")
      return reply({ executionContextId: 1 });
    if (method === "Runtime.evaluate")
      return reply({ result: { objectId: "capture" } });
    if (method === "Page.captureScreenshot") {
      assert.equal(params.captureBeyondViewport, false);
      clips.push(params.clip);
      return reply({
        data: Buffer.from("RIFF....WEBPsample").toString("base64"),
      });
    }
    if (params.functionDeclaration.includes("this.read")) {
      const value = first
        ? {
            type: "dom",
            root: 1,
            width: 1000,
            height: 500,
            rows: [],
            previews: [
              [2, 1, 600, 50, 350, 400, 600, 50, 2],
              [3, 2, 750, 0, 900, 500, 750, 0, 1],
            ],
          }
        : null;
      first = false;
      return reply({ result: { value } });
    }
    return reply({});
  };
  const capture = domStream(cdp, client, () => {});
  t.after(() => capture.stop());
  await flush();
  assert.equal(clips.length, 0);
  client.emit(
    "message",
    Buffer.from('{"type":"images","version":1,"previews":1,"clip":{"x":1}}'),
    false,
  );
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(400);
    await flush();
  }
  assert.equal(clips.length, 3);
  for (const clip of clips)
    assert.deepEqual(clip, {
      x: 600,
      y: 50,
      width: 350,
      height: 400,
      scale: 1,
    });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].readUInt32BE(), 0x80000002);
  for (let i = 0; i < 100; i++) {
    t.mock.timers.tick(100);
    await flush();
  }
  const backedOff = clips.length;
  assert.ok(backedOff < 13, "static preview capture slows down");
  assert.equal(sent.length, 2);
  capture.interact();
  t.mock.timers.tick(100);
  await flush();
  assert.equal(clips.length, backedOff + 1, "input wakes the preview");
  for (let i = 0; i < 10; i++) {
    capture.interact();
    t.mock.timers.tick(20);
    await flush();
  }
  assert.equal(
    clips.length,
    backedOff + 1,
    "key repeats respect the active capture interval",
  );
  capture.pause();
  await flush();
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(clips.length, backedOff + 1);
});

function observeFixture() {
  let mutate;
  const window = Object.assign(new EventTarget(), { scrollX: 0, scrollY: 0 });
  const text = { nodeType: 3, data: "one" };
  const document = Object.assign(new EventTarget(), {
    body: {
      localName: "body",
      attributes: [],
      childNodes: [text],
      contains: (n) => n === text,
    },
    documentElement: { attributes: [] },
    head: { contains: (n) => n === document.head },
    styleSheets: [],
    adoptedStyleSheets: [],
    querySelectorAll: () => [],
    getSelection: () => null,
  });
  const viewport = {
    document,
    window,
    performance,
    scrollX: 0,
    scrollY: 0,
    devicePixelRatio: 1,
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    innerWidth: 640,
    innerHeight: 320,
    HTMLImageElement: class {},
    MutationObserver: class {
      constructor(cb) {
        mutate = (target = text) => cb([{ target, removedNodes: [] }]);
      }
      observe() {}
      disconnect() {}
    },
    setTimeout,
    clearTimeout,
  };
  const cap = runInNewContext(
    "(" + observeDocument.toString() + ")(2048)",
    viewport,
  );
  return { cap, document, window, text, mutate, viewport };
}

test("sidebar capture ignores temporary viewports without losing edits or real resizes", (t) => {
  const { cap, document, text, mutate, viewport } = observeFixture();
  t.after(() => cap.close());
  let now = 0;
  viewport.performance = { now: () => now };
  document.body.childNodes.push({
    nodeType: 1,
    localName: "webview",
    isConnected: true,
    getBoundingClientRect: () => ({
      left: 400,
      top: 0,
      right: 640,
      bottom: 320,
    }),
  });
  assert.equal(cap.read().previews.length, 1);
  viewport.innerWidth = viewport.innerHeight = 1;
  text.data = "during capture";
  mutate();
  assert.equal(cap.read(), null);
  viewport.innerWidth = 240;
  viewport.innerHeight = 320;
  now += 40;
  assert.equal(cap.read(), null);
  viewport.innerWidth = 640;
  const restored = cap.read();
  assert.equal(restored.rows[0][2], "during capture");
  assert.equal(restored.previews, undefined);
  viewport.innerWidth = 500;
  assert.equal(cap.read(), null);
  now += 200;
  const resized = cap.read();
  assert.equal(resized.width, 500);
  assert.equal(resized.previews[0][4], 100);
});

test("an unchanged webview tracks sidebar layout changes, including collapse and reopen", (t) => {
  const { cap, document, mutate, viewport } = observeFixture();
  t.after(() => cap.close());
  let width = 0,
    now = 0;
  viewport.performance = { now: () => now };
  const panel = {
    nodeType: 1,
    localName: "webview",
    isConnected: true,
    checkVisibility: () => width > 0,
    getBoundingClientRect: () => ({
      left: 640 - width,
      right: 640,
      top: 0,
      bottom: 300,
    }),
  };
  document.body.childNodes.push(panel);
  viewport.getComputedStyle = () => ({
    getPropertyValue: (name) => (name === "width" ? width + "px" : ""),
  });
  const snapshot = cap.read();
  const slot = snapshot.rows.find((row) => row[1] === "div")[0];
  for (width of [240, 340, 0, 270]) {
    mutate(document.documentElement);
    const patch = cap.read();
    const changed = patch.rows.find((row) => row[0] === slot);
    assert.equal(changed[1], "div");
    assert.ok(changed[2][0][1].startsWith("width:" + width + "px;"));
    assert.equal(patch.previews.length, width ? 1 : 0);
    mutate();
    assert.ok(!cap.read().rows.some((row) => row[0] === slot));
  }
  // CSS transitions can also finish with no DOM mutations.
  width = 300;
  now += 600;
  assert.equal(cap.read().previews[0][4], 300);
  now += 600;
  assert.equal(cap.read(), null);
});

test("document scrolling uses the mirror root on snapshot, scroll and resume", async (t) => {
  const { cap, document, window } = observeFixture();
  t.after(() => cap.close());
  const offsets = (packet) => Array.from(packet.offsets, (row) => [...row]);
  window.scrollX = 32;
  window.scrollY = 900;
  assert.deepEqual(offsets(cap.read()), [[0, 32, 900]]);
  const pending = cap.read(false, 650);
  window.scrollX = window.scrollY = 0;
  document.dispatchEvent(new Event("scroll"));
  const top = await pending;
  assert.deepEqual(offsets(top), [[0, 0, 0]]);
  assert.equal(top.rows.length, 0);
  document.dispatchEvent(new Event("selectionchange"));
  assert.deepEqual(offsets(cap.read()), []);
  cap.pause();
  window.scrollY = 450;
  assert.deepEqual(offsets(cap.read(true)), [[0, 0, 450]]);
});

test("an idle read wakes on changes, cancels on pause and stops cleanly", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { cap, document, text, mutate } = observeFixture();
  const first = cap.read();
  assert.ok(first.root);
  assert.equal(first.canConfirmTouch, true);
  assert.equal(first.touchId, undefined);
  const confirm = cap.read(false, 650);
  document.activeElement = document.body;
  cap.confirmTouch(42);
  const focus = await confirm;
  assert.equal(focus.touchId, 42);
  assert.equal(focus.focused, first.root);
  document.activeElement = null;
  document.dispatchEvent(new Event("focusout"));
  assert.equal(cap.read().focused, 0);
  const pending = cap.read(false, 650);
  assert.equal(typeof pending.then, "function");
  text.data = "two";
  mutate();
  assert.equal((await pending).rows[0][2], "two");
  const cssText = "body { color: navy; }";
  document.styleSheets.push({ cssRules: [{ cssText }] });
  mutate(document.head);
  assert.equal(cap.read().css, cssText);
  mutate(document.head);
  assert.equal(cap.read().css, undefined, "unchanged styles stay local");
  document.styleSheets.length = 0;
  mutate(document.head);
  assert.equal(cap.read().css, "", "removing the last stylesheet clears it");
  const timeout = cap.read(false, 650);
  t.mock.timers.tick(650);
  assert.equal(await timeout, null);
  for (const type of ["mouseover", "selectionchange", "input", "scroll"]) {
    const wait = cap.read(false, 650);
    document.dispatchEvent(new Event(type));
    assert.equal((await wait).type, "dom");
  }
  const idle = cap.read(false, 650);
  cap.pause();
  assert.equal(await idle, null);
  text.data = "updated";
  mutate();
  assert.equal(cap.read(true).rows[0][2], "updated");
  const last = cap.read(false, 650);
  cap.close();
  assert.equal(await last, null);
});

function focusedField(document, localName = "input") {
  const field = {
    nodeType: 1,
    localName,
    type: "text",
    value: "abcde",
    attributes: [],
    childNodes: [],
    matches: () => false,
    selectionStart: 1,
    selectionEnd: 3,
    selectionDirection: "backward",
    scrollLeft: 4,
    scrollTop: 0,
    isConnected: true,
  };
  document.activeElement = field;
  document.body.childNodes.push(field);
  document.body.contains = (n) => n === field;
  return field;
}

test("draft receipts require the exact trusted insertion including split paragraphs", (t) => {
  const { cap, document } = observeFixture();
  t.after(() => cap.close());
  const field = focusedField(document, "textarea");
  const text = "第一行\n\n第二行";
  const parts = ["第一行", null, null, "第二行"];
  function insert(events, value, trusted = true) {
    field.value = "abcde";
    const { editor } = cap.read(true);
    assert.ok(cap.beginEdit("insert", editor.revision, editor.id));
    field.value = value;
    for (const data of events) {
      document.dispatchEvent(
        Object.defineProperties(new Event("input"), {
          target: { value: field },
          isTrusted: { value: trusted },
          inputType: { value: "insertText" },
          data: { value: data },
        }),
      );
    }
    cap.finishEdit(1, "", text);
    return cap.read().editResult.status;
  }
  const expected = "a" + text + "de";
  assert.equal(insert(parts, expected), "inserted");
  assert.equal(insert(parts, expected, false), "unconfirmed");
  assert.equal(insert(parts, "abcde"), "unconfirmed");
  assert.equal(insert(parts.slice(1), expected), "unconfirmed");
  assert.equal(insert([], expected), "unconfirmed");
});

test("form editor revisions reject stale selection, value and focus without exposing protected text", (t) => {
  const { cap, document } = observeFixture();
  t.after(() => cap.close());
  const field = focusedField(document);
  const { editor } = cap.read();
  assert.equal(editor.selected, 2);
  assert.equal(editor.direction, "backward");
  assert.equal(editor.scrollX, 4);
  assert.ok(cap.beginEdit("copy", editor.revision, editor.id));
  cap.finishEdit(1, "unconfirmed", "");
  assert.deepEqual(
    { ...cap.read().editResult },
    { id: 1, status: "unconfirmed" },
  );
  field.selectionStart++;
  field.selectionEnd++;
  assert.equal(cap.beginEdit("cut", editor.revision, editor.id), null);
  const next = cap.read().editor;
  assert.notEqual(next.revision, editor.revision);
  field.value = "zyxwv";
  assert.equal(cap.beginEdit("paste", next.revision, next.id), null);
  field.readOnly = true;
  assert.equal(cap.read(true).editor.writable, false);
  field.type = "password";
  field.value = "private-sample";
  document.dispatchEvent(new Event("selectionchange"));
  const packet = cap.read();
  assert.equal(packet.editor.protected, true);
  assert.equal(packet.editor.start, undefined);
  assert.equal(packet.editor.selected, 0);
  assert.ok(!JSON.stringify(packet).includes(field.value));
  document.activeElement = null;
  assert.equal(
    cap.beginEdit("paste", packet.editor.revision, packet.editor.id),
    null,
  );
});

test("DOM commands verify target before dispatch, reject repeats and do not race later clicks", async (t) => {
  const cdp = new EventEmitter(),
    client = new EventEmitter();
  client.bufferedAmount = 0;
  client.send = () => {};
  const calls = [],
    receipts = [];
  let readOnly = false,
    selected = 3,
    invalid = false,
    interrupt;
  cdp.send = (raw) => {
    const { id, method, params } = JSON.parse(raw);
    const reply = (result) =>
      cdp.emit("message", JSON.stringify({ id, result }));
    if (method === "Page.getFrameTree")
      return reply({ frameTree: { frame: { id: "doc" } } });
    if (method === "Page.createIsolatedWorld")
      return reply({ executionContextId: 1 });
    if (method === "Runtime.evaluate")
      return reply({ result: { objectId: "obj" } });
    if (method.startsWith("Input.")) {
      calls.push([method, params]);
      return reply({});
    }
    if (params.functionDeclaration.includes("this.beginEdit")) {
      assert.deepEqual(
        params.arguments.slice(1).map((a) => a.value),
        [42, 10],
      );
      interrupt?.();
      return reply({
        result: {
          value: invalid
            ? null
            : { id: 10, revision: 42, writable: !readOnly, selected },
        },
      });
    }
    if (params.functionDeclaration.includes("this.finishEdit"))
      receipts.push(params.arguments[1].value);
    return reply({ result: { value: null } });
  };
  const stream = domStream(cdp, client, () => {}, true);
  t.after(() => stream.stop());
  await flush();
  const edit = (id, op, text) =>
    stream.performEdit({
      id,
      op,
      revision: 42,
      target: 10,
      text,
      commands: ["delete"],
    });
  await edit(1, "copy");
  await edit(1, "copy");
  await edit(2, "arbitrary");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0][1].commands, ["copy"]);
  assert.equal(calls[1][1].commands, undefined);
  readOnly = true;
  await edit(3, "cut");
  await edit(4, "paste");
  await edit(5, "insert", "rejected");
  readOnly = false;
  selected = 0;
  await edit(6, "copy");
  invalid = true;
  await edit(7, "paste");
  invalid = false;
  interrupt = () => stream.cancelEdit();
  await edit(8, "insert", "cancelled");
  interrupt = null;
  assert.equal(calls.length, 2);
  assert.deepEqual(receipts, ["", ...Array(6).fill("stale")]);
  await edit(9, "paste");
  assert.deepEqual(calls[2][1].commands, ["paste"]);
  await edit(10, "insert", "中文");
  assert.deepEqual(calls.at(-1), ["Input.insertText", { text: "中文" }]);
  await edit(11, "insert", "a".repeat(32769));
  assert.equal(calls.length, 5);
});

test("Monaco EditContext tracks selection, rejects stale edits and verifies trusted text updates", (t) => {
  const { cap, document } = observeFixture();
  t.after(() => cap.close());
  const field = focusedField(document, "div");
  const widget = { querySelector: () => null };
  field.matches = (s) => s.includes(".native-edit-context");
  field.closest = (s) => (s === ".monaco-editor" ? widget : null);
  const context = (field.editContext = Object.assign(new EventTarget(), {
    text: "private",
    selectionStart: 0,
    selectionEnd: 3,
  }));
  const { editor } = cap.read();
  assert.equal(editor.kind, "monaco");
  assert.equal(editor.writable, true);
  assert.equal(editor.selected, 3);
  assert.doesNotMatch(JSON.stringify(editor), /private/);
  context.selectionStart++;
  context.selectionEnd++;
  assert.equal(cap.beginEdit("insert", editor.revision, editor.id), null);
  const next = cap.read(true).editor;
  assert.ok(cap.beginEdit("insert", next.revision, next.id));
  context.dispatchEvent(
    Object.defineProperties(new Event("textupdate"), {
      isTrusted: { value: true },
      text: { value: "中文" },
    }),
  );
  cap.finishEdit(1, "", "中文");
  assert.equal(cap.read().editResult.status, "inserted");
  field.closest = (s) => (s === ".monaco-editor" ? widget : field);
  assert.equal(cap.read(true).editor.writable, false);
});
