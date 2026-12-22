import test from "node:test";
import assert from "node:assert/strict";
import { openStream, stopStream } from "../public/stream.js";

test("parallel viewers isolate frames and ignore late decodes after closing a tile", async (t) => {
  const frames = [];
  const originals = new Map();
  function override(key, value) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  t.after(() => {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  override("location", { protocol: "https:", host: "example.test" });
  override(
    "WebSocket",
    class {
      readyState = 1;
      sent = [];
      constructor(url, protocols) {
        this.url = url;
        this.protocols = protocols;
      }
      send(data) {
        this.sent.push(JSON.parse(data));
      }
      close() {
        this.readyState = 3;
      }
      frame(seq, width) {
        this.onmessage({ data: JSON.stringify({ width, height: 480, seq }) });
        this.onmessage({ data: new ArrayBuffer(1) });
      }
    },
  );
  override(
    "createImageBitmap",
    () => new Promise((resolve) => frames.push(resolve)),
  );
  function open(app, recovering) {
    const tile = {
      tab: { host: "mac", app, mode: "frames" },
      surface: {},
      frame: {},
      canvas: {},
      display: {
        draw(bitmap) {
          tile.last = bitmap;
        },
        clear() {
          tile.last = null;
        },
      },
    };
    const noop = () => {};
    openStream(tile, {
      viewerId: "page",
      recovering,
      progress: noop,
      activity: noop,
      resize: noop,
      update: noop,
      ready: noop,
      closed: noop,
    });
    return tile;
  }
  const one = open("codex", false),
    two = open("dsh", true);
  assert.equal(one.socket.protocols.at(-1), "kitedock.viewer.page");
  assert.equal(two.socket.protocols.at(-1), "kitedock.resume.page");
  assert.equal(two.socket.url, "wss://example.test/mirror/mac/dsh/frames");
  const old = one.socket;
  old.frame(1, 640);
  two.socket.frame(1, 900);
  old.frame(2, 750);
  function bitmap() {
    return {
      width: 100,
      height: 50,
      close() {
        this.closed = true;
      },
    };
  }
  const first = bitmap(),
    second = bitmap(),
    late = bitmap();
  frames[1](second);
  frames[0](first);
  await Promise.resolve();
  assert.equal(one.width, 640);
  assert.equal(two.width, 900);
  assert.equal(one.last, first);
  assert.equal(two.last, second);
  stopStream(one);
  frames[2](late);
  await Promise.resolve();
  assert.equal(late.closed, true);
  assert.equal(one.last, null);
  assert.equal(one.surface.hidden, true);
  assert.equal(two.live, true);
  assert.equal(two.last, second);
  assert.deepEqual(old.sent, [{ type: "ack", seq: 1 }]);
  assert.deepEqual(two.socket.sent, [{ type: "ack", seq: 1 }]);
  stopStream(two);
});
