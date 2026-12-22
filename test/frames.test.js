import test from "node:test";
import assert from "node:assert/strict";
import { encodeFrame, frameQueue } from "../src/desktop/frames.js";
import { restoreFrame } from "../public/renderer.js";
import { domDecoder } from "../public/images.js";
import { encodePatch } from "../src/desktop/dom-stream.js";

test("frame deltas reconstruct the prior encoded bytes including disjoint ranges", () => {
  const base = Buffer.alloc(12500, 1),
    next = Buffer.from(base);
  next.fill(0, 1024, 2048);
  next.fill(2, 8040, 8520);
  next[12499] = 0;
  const { payload, reuse } = encodeFrame(next, base);
  assert.ok(payload.length < next.length / 2);
  assert.deepEqual(Buffer.from(restoreFrame(payload, base, reuse)), next);
  assert.deepEqual(Buffer.from(restoreFrame(next, null)), next);
  assert.throws(() => restoreFrame(payload, null, reuse));
  assert.throws(() => restoreFrame(payload, base, [0, 10, 1, 2]));
  assert.throws(() => restoreFrame(payload, base, [0, 15000]));
});
function fixture(t, modern = true) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const packets = [],
    released = [];
  const client = {
    readyState: 1,
    bufferedAmount: 0,
    send: (b) => packets.push(typeof b === "string" ? JSON.parse(b) : b),
  };
  const q = frameQueue(client, modern, () => {});
  t.after(() => q.close());
  const put = (value, length = 7) =>
    q.push(Buffer.alloc(length, value).toString("base64"), 800, 600, true, () =>
      released.push(value),
    );
  return {
    q,
    put,
    packets,
    released,
    client,
    tick: (ms) => t.mock.timers.tick(ms),
  };
}
test("only the newest unsent frame survives; late and repeated acknowledgements cannot open slots", (t) => {
  const { q, put, packets, released, tick } = fixture(t);
  for (let i = 1; i <= 6; i++) {
    put(i);
    tick(33);
  }
  assert.equal(packets.length, 8);
  assert.deepEqual(released, [1, 2, 3, 4, 5]);
  q.ack(99);
  q.ack();
  assert.equal(packets.length, 8);
  q.ack(2);
  assert.equal(packets[8].seq, 5);
  assert.equal(packets[9][0], 6);
  put(7);
  tick(33);
  q.ack(2);
  assert.equal(packets.length, 10);
  q.ack(3);
  assert.equal(packets[11][0], 7);
  q.ack(4);
  tick(33);
  put(7);
  assert.equal(packets.length, 12);
  q.close();
  tick(1000);
  assert.equal(packets.length, 12);
});
test("video byte limit and transport backpressure", (t) => {
  const { client, put, q, packets, tick } = fixture(t);
  client.bufferedAmount = 600000;
  put(1, 500000);
  tick(40);
  assert.equal(packets.length, 0);
  client.bufferedAmount = 0;
  tick(40);
  assert.equal(packets.length, 2);
  tick(40);
  put(2, 500000);
  assert.equal(packets.length, 2);
  q.ack(1);
  assert.equal(packets.length, 4);
});
test("a legacy viewer receives complete frames one at a time", (t) => {
  const { put, q, packets, tick } = fixture(t, false);
  put(1);
  tick(100);
  put(2);
  tick(100);
  assert.equal(packets.length, 2);
  assert.equal(packets[0].seq, undefined);
  q.ack();
  assert.equal(packets[2][0], 2);
  assert.equal(packets.length, 3);
});
test("a transient 1x1 DOM viewport keeps the last real size and all ordered edits", async () => {
  const read = domDecoder();
  const start = { type: "dom", root: 1, width: 3008, height: 1626 };
  const tiny = {
    type: "dom",
    width: 1,
    height: 1,
    rows: [[4, "#", "content".repeat(800)]],
    offsets: [[3, 0, 10000]],
  };
  assert.deepEqual(await read(JSON.stringify(start)), start);
  const compressed = Uint8Array.from(encodePatch(tiny, true)).buffer;
  for (const data of [compressed, JSON.stringify(tiny)])
    assert.deepEqual(await read(data), { ...tiny, width: 3008, height: 1626 });
  const resized = { type: "dom", width: 800, height: 800 };
  assert.deepEqual(await read(JSON.stringify(resized)), resized);
  assert.deepEqual(await read(compressed), { ...tiny, ...resized });
  assert.deepEqual(await domDecoder()(compressed), tiny);
});

test("compressed patches can pass between interleaved image and preview chunks", async () => {
  const read = domDecoder(),
    packet = { type: "dom", rows: [[1, "#", "中文".repeat(4000)]] };
  const toArray = (b) => Uint8Array.from(b).buffer;
  const part = (type, text) =>
    toArray([0, 0, 0, 0, type, ...Buffer.from(text)]);
  assert.equal(await read(part(2, "img")), null);
  assert.equal(await read(part(4, "pre")), null);
  const patch = encodePatch(packet, true);
  assert.ok(Buffer.isBuffer(patch) && patch.length < 1024);
  assert.deepEqual(await read(toArray(patch)), packet);
  assert.equal(Buffer.from(await read(part(5, "view"))).toString(), "preview");
  assert.equal(Buffer.from(await read(part(3, "data"))).toString(), "imgdata");
  assert.deepEqual(await read(encodePatch(packet, false)), packet);
  await assert.rejects(read(part(1, "bad gzip")));
  await assert.rejects(read(part(99, "bad type")));
});

test("stalled video closes after missing ACKs but not during an idle desktop", (t) => {
  const { client, put, q, tick } = fixture(t);
  const closed = [];
  client.close = (code) => closed.push(code);
  put(1);
  q.ack(1);
  tick(60000);
  put(2);
  tick(29999);
  q.ack(1);
  assert.deepEqual(closed, []);
  tick(1);
  assert.deepEqual(closed, [4011]);
});

test("a temporary one-pixel capture keeps previews and delivers ordered edits", async () => {
  const decode = domDecoder();
  await decode('{"type":"dom","root":1,"width":800,"height":600}');
  const patch = await decode(
    '{"type":"dom","width":1,"height":1,"previews":[],"rows":[[4,"#","edit"]]}',
  );
  assert.equal(patch.previews, undefined);
  assert.equal(patch.width, 800);
  assert.equal(patch.rows[0][2], "edit");
});
