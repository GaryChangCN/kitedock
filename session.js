import { WebSocket } from "ws";
import { input } from "./bridge.js";
import { domStream } from "./dom-stream.js";

const sessions = new Map();
export async function connect(client, { key, channel, open }) {
  const dom = channel === "dom";
  let capture,
    paused = false;
  client.on("error", () => client.terminate());
  let url;
  try {
    url = await open();
  } catch {
    return client.close(4010, "Application unavailable");
  }
  if (client.readyState !== WebSocket.OPEN) return;
  sessions.get(key)?.close(4001, "Replaced");
  sessions.set(key, client);
  const cdp = new WebSocket(url, {
    handshakeTimeout: 3000,
    perMessageDeflate: false,
  });
  let id = 0,
    width = 0,
    height = 0,
    premultiplied,
    frameID,
    streamID,
    lastFrame = 0,
    lastInput = 0,
    snapshot,
    metrics,
    hidden = false,
    pending;
  const call = (method, params = {}) => {
    if (cdp.readyState !== WebSocket.OPEN) return;
    cdp.send(JSON.stringify({ id: ++id, method, params }));
    return id;
  };
  const show = (data, w, h, isStream = false) => {
    if (!data || !w || !h || client.readyState !== WebSocket.OPEN) return;
    if (width !== w || height !== h || premultiplied !== isStream) {
      premultiplied = isStream;
      width = w;
      height = h;
      client.send(JSON.stringify({ width, height, premultiplied }));
    }
    client.send(Buffer.from(data, "base64"));
    lastFrame = Date.now();
  };
  function frame({ data, metadata, sessionId }) {
    if (frameID != null) {
      // Chromium allows multiple outstanding frames. Keep the latest, including
      // the final frame of an animation when the renderer goes idle.
      if (pending)
        call("Page.screencastFrameAck", { sessionId: pending.sessionId });
      pending = { data, metadata, sessionId };
      return;
    }
    frameID = sessionId;
    show(data, metadata.deviceWidth, metadata.deviceHeight, true);
  }
  // Some Electron windows stop producing frames while occluded.
  const fallback = dom
    ? null
    : setInterval(() => {
        if (
          snapshot ||
          metrics ||
          frameID != null ||
          Date.now() - lastFrame < 350
        )
          return;
        if (
          !lastFrame ||
          lastInput > lastFrame ||
          (hidden && Date.now() - lastFrame > 1100)
        )
          metrics = call("Page.getLayoutMetrics");
      }, 400);
  client.on("close", () => {
    clearInterval(fallback);
    if (sessions.get(key) === client) sessions.delete(key);
    capture?.stop();
    cdp.close();
  });
  cdp.on("error", () => cdp.terminate());
  cdp.on("close", () => client.close(4010, "Application disconnected"));
  cdp.on("open", () => {
    // Scope focus emulation to the connected CDP session. This keeps
    // Harness rendering behind the browser without raising the native window.
    call("Emulation.setFocusEmulationEnabled", { enabled: true });
    if (dom) {
      capture = domStream(cdp, client, (w, h) => {
        width = w;
        height = h;
      });
      return;
    }
    streamID = call("Page.startScreencast", {
      format: "png",
      maxWidth: 2560,
      maxHeight: 1800,
    });
  });
  if (!dom)
    cdp.on("message", (raw) => {
      const { method, params, id: reply, result, error } = JSON.parse(raw);
      if (method === "Page.screencastFrame") {
        frame(params);
      } else if (method === "Page.screencastVisibilityChanged") {
        hidden = !params.visible;
      } else if (reply && reply === metrics) {
        metrics = null;
        if (!error) {
          const { clientWidth: w, clientHeight: h } = result.cssLayoutViewport;
          snapshot = {
            id: call("Page.captureScreenshot", { format: "png" }),
            w,
            h,
            start: Date.now(),
          };
        }
      } else if (reply && reply === snapshot?.id) {
        if (!error && lastFrame < snapshot.start)
          show(result.data, snapshot.w, snapshot.h);
        snapshot = null;
      } else if (error && reply === streamID)
        client.close(4011, "Screencast unavailable");
    });
  client.on("message", (raw, binary) => {
    if (binary || sessions.get(key) !== client) return;
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (capture && m?.type === "pause" && width && !paused) {
      paused = true;
      capture.pause();
      call("Emulation.setFocusEmulationEnabled", { enabled: false });
      return;
    }
    if (paused) {
      if (
        m?.type === "resume" &&
        Number.isSafeInteger(m.serial) &&
        m.serial > 0
      ) {
        paused = false;
        call("Emulation.setFocusEmulationEnabled", { enabled: true });
        capture.wake(m.serial);
      }
      return;
    }
    if (m?.type === "ping") {
      if (
        Number.isSafeInteger(m.id) &&
        m.id > 0 &&
        client.readyState === WebSocket.OPEN
      )
        client.send(JSON.stringify({ type: "pong", id: m.id }));
      return;
    }
    if (m?.type === "ack" && frameID != null) {
      call("Page.screencastFrameAck", { sessionId: frameID });
      frameID = null;
      if (pending) {
        const next = pending;
        pending = null;
        frame(next);
      }
      return;
    }
    const command = input(m, width, height);
    if (command) {
      call(...command);
      if (m.type !== "mouseMoved") {
        lastInput = Date.now();
        capture?.interact();
      }
    }
  });
}
