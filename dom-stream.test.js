import { runInNewContext } from "node:vm";
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import { domStream, observeDocument } from "./dom-stream.js";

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

test("an idle read wakes on changes, cancels on pause and stops cleanly", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let mutate;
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
  const cap = runInNewContext("(" + observeDocument.toString() + ")(2048)", {
    document,
    window: new EventTarget(),
    performance,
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
  });
  assert.ok(cap.read().root);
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
