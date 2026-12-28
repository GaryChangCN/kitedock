import test from "node:test";
import assert from "node:assert/strict";
import { openStream, stopStream } from "../public/stream.js";

function fixture(t, availableSize) {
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
      reply(percent, failed = false) {
        this.onmessage({
          data: JSON.stringify({ type: "zoom", percent, failed }),
        });
      }
      frame(seq, width, canZoom = true, canResize = false) {
        this.onmessage({
          data: JSON.stringify({ width, height: 480, seq, canZoom, canResize }),
        });
        this.onmessage({ data: new ArrayBuffer(1) });
      }
    },
  );
  override(
    "createImageBitmap",
    () => new Promise((resolve) => frames.push(resolve)),
  );
  function open(
    app,
    recovering,
    host = "mac",
    storageKey = "mirror.tabs.user.test",
  ) {
    const tile = {
      tab: { host, app, mode: "frames" },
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
      availableSize,
      storageKey,
      recovering,
      progress: noop,
      activity: noop,
      resize: noop,
      update: noop,
      ready: noop,
      closed: noop,
    });
    t.after(() => stopStream(tile));
    return tile;
  }
  function bitmap() {
    return {
      width: 100,
      height: 50,
      close() {
        this.closed = true;
      },
    };
  }
  const values = new Map();
  override("localStorage", {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  });
  async function draw(tile, seq = 1, canZoom = true, canResize = false) {
    tile.socket.frame(seq, 800, canZoom, canResize);
    frames.at(-1)(bitmap());
    await Promise.resolve();
  }
  return { open, draw, frames, bitmap, values };
}

test("parallel viewers isolate frames and ignore late decodes after closing a tile", async (t) => {
  const { open, frames, bitmap } = fixture(t);
  const one = open("codex", false),
    two = open("dsh", true);
  assert.equal(one.socket.protocols.at(-1), "kitedock.viewer.page");
  assert.equal(two.socket.protocols.at(-1), "kitedock.resume.page");
  assert.equal(two.socket.url, "wss://example.test/mirror/mac/dsh/frames");
  const old = one.socket;
  old.frame(1, 640);
  two.socket.frame(1, 900);
  old.frame(2, 750);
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

test("each account, device and app restores only its confirmed zoom once per connection", async (t) => {
  const { open, draw, values } = fixture(t);
  const codex = open("codex"),
    dsh = open("dsh"),
    second = open("codex", false, "studio");
  for (const tile of [codex, dsh, second]) await draw(tile);
  codex.setZoom(75);
  dsh.setZoom(125);
  second.setZoom(90);
  assert.equal(values.size, 0);
  dsh.socket.reply(125);
  second.socket.reply(90);
  codex.socket.reply(75);
  assert.equal(values.size, 3);
  for (const tile of [codex, dsh, second]) stopStream(tile);
  for (const [host, app, percent] of [
    ["mac", "codex", 75],
    ["mac", "dsh", 125],
    ["studio", "codex", 90],
  ]) {
    const tile = open(app, true, host);
    assert.deepEqual(tile.socket.sent, []);
    await draw(tile);
    assert.equal(tile.remoteZoom, 100);
    tile.setZoom(110);
    tile.socket.reply(percent);
    assert.equal(tile.remoteZoom, percent);
    await draw(tile, 2);
    assert.deepEqual(
      tile.socket.sent.filter((m) => m.type === "zoom"),
      [{ type: "zoom", percent }],
    );
    stopStream(tile);
  }
  const other = open("codex", false, "mac", "mirror.tabs.user.other");
  await draw(other);
  assert.deepEqual(other.socket.sent, [{ type: "ack", seq: 1 }]);
});

test("failed, cancelled and stale zoom changes preserve preferences, explicit reset clears them", async (t) => {
  const { open, draw, values } = fixture(t);
  const tile = open("codex");
  await draw(tile);
  tile.setZoom(80);
  tile.socket.reply(80);
  tile.setZoom(90);
  tile.socket.reply(80, true);
  const old = tile.socket;
  tile.setZoom(100);
  stopStream(tile);
  old.reply(100);
  assert.deepEqual([...values.values()], ["80"]);
  const next = open("codex", true);
  await draw(next);
  next.socket.reply(100, true);
  assert.deepEqual([...values.values()], ["80"]);
  next.setZoom(90);
  next.socket.reply(90);
  next.setZoom(100);
  next.socket.reply(100);
  assert.equal(values.size, 0);
  const reset = open("codex");
  await draw(reset);
  assert.deepEqual(reset.socket.sent, [{ type: "ack", seq: 1 }]);
});

test("invalid or unavailable storage and streams without zoom never trigger restoration", async (t) => {
  const { open, draw, values } = fixture(t);
  const first = open("codex");
  await draw(first);
  first.setZoom(110);
  first.socket.reply(110);
  const unsupported = open("codex");
  await draw(unsupported, 1, false);
  unsupported.setZoom(125);
  assert.equal(unsupported.socket.sent.length, 1);
  values.set([...values.keys()][0], "110px");
  const invalid = open("codex");
  await draw(invalid);
  assert.equal(invalid.socket.sent.length, 1);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw Error("storage blocked");
    },
  });
  const blocked = open("codex");
  await draw(blocked);
  blocked.setZoom(125);
  blocked.socket.reply(125);
  assert.equal(blocked.remoteZoom, 125);
});

test("viewport changes wait for zoom, coalesce rotation, and persist only confirmed preferences", async (t) => {
  let available = { width: 430, height: 900 };
  const { open, draw, values } = fixture(t, () => available);
  const key = "mirror.tabs.user.test.viewport.mac/codex";
  values.set(key, JSON.stringify("auto"));
  values.set("mirror.tabs.user.test.zoom.mac/codex", "125");
  const tile = open("codex");
  await draw(tile, 1, true, true);
  const socket = tile.socket;
  const reply = (size, failed = false) =>
    socket.onmessage({
      data: JSON.stringify({ type: "viewport", size, failed }),
    });
  const requests = () => socket.sent.filter((m) => m.type === "viewport");
  assert.equal(requests().length, 0);
  socket.reply(125);
  assert.deepEqual(requests(), [{ type: "viewport", size: available }]);
  available = { width: 780, height: 430 };
  tile.adapt();
  available = { width: 900, height: 430 };
  tile.adapt();
  assert.equal(requests().length, 1);
  reply(requests()[0].size);
  assert.deepEqual(requests()[1].size, available);
  reply(available);
  tile.adapt();
  assert.equal(requests().length, 2);
  assert.equal(values.get(key), JSON.stringify("auto"));
  tile.setViewport({ width: 1280, height: 720 });
  reply(available, true);
  assert.equal(tile.viewport, "auto");
  tile.setViewport({ width: 1280, height: 720 });
  reply({ width: 1280, height: 720 });
  assert.deepEqual(JSON.parse(values.get(key)), tile.appliedSize);
  const other = open("codex", false, "other");
  await draw(other, 1, true, true);
  assert.deepEqual(other.socket.sent, [{ type: "ack", seq: 1 }]);
  tile.setViewport(null);
  reply(null);
  assert.equal(values.has(key), false);
  assert.equal(tile.appliedSize, null);
  assert.equal(tile.remoteZoom, 125);
});

test("legacy clients ignore remembered sizes, including manual requests", async (t) => {
  const { open, draw, values } = fixture(t);
  values.set(
    "mirror.tabs.user.test.viewport.mac/dsh",
    JSON.stringify({ width: 800, height: 600 }),
  );
  const tile = open("dsh");
  await draw(tile);
  tile.setViewport({ width: 1200, height: 800 });
  assert.deepEqual(tile.socket.sent, [{ type: "ack", seq: 1 }]);
});
