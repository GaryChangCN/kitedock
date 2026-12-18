import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import { domStream } from "./dom-stream.js";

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
