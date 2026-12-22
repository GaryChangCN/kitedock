import { test } from "node:test";
import assert from "node:assert/strict";
import { latency } from "../public/latency.js";

test("only a previously responsive, silent connection is recovered after three missed beats", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  globalThis.document = { hidden: false };
  t.after(() => delete globalThis.document);
  const recovered = [],
    sent = [];
  const meter = latency(
    () => {},
    (socket) => recovered.push(socket),
  );
  const ws = { readyState: 1, send: (text) => sent.push(JSON.parse(text).id) };
  const beat = () => t.mock.timers.tick(5000);
  meter.start(ws);
  for (let i = 0; i < 5; i++) beat();
  assert.deepEqual(recovered, []);
  meter.pong(sent.at(-1));
  beat();
  beat();
  beat();
  meter.activity();
  beat();
  beat();
  beat();
  assert.deepEqual(recovered, []);
  beat();
  beat();
  assert.deepEqual(recovered, [ws]);
  meter.stop();
});
