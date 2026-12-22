import { clipboardPreview } from "./clipboard.js";
import { nativeSession } from "./native.js";
import { frameQueue } from "./frames.js";
import { WebSocket } from "ws";
import { input } from "./bridge.js";
import { domStream } from "./dom-stream.js";

const sessions = new Map();
const pending = new Map();
export async function connect(
  client,
  { key, channel, open, modern = client.protocol === "kitedock.v2" },
) {
  const dom = channel === "dom";
  let capture,
    paused = false;
  client.on("error", () => client.terminate());
  // Ownership follows the latest connection request, not discovery order.
  // An old, slow window probe must never replace a newer controller.
  pending.get(key)?.close(4001, "Replaced");
  pending.set(key, client);
  client.once("close", () => {
    if (pending.get(key) === client) pending.delete(key);
    if (sessions.get(key) === client) sessions.delete(key);
  });
  let url;
  try {
    url = await open();
  } catch {
    return client.close(4010, "Application unavailable");
  }
  if (client.readyState !== WebSocket.OPEN || pending.get(key) !== client)
    return;
  pending.delete(key);
  sessions.get(key)?.close(4001, "Replaced");
  sessions.set(key, client);
  if (url?.native) {
    if (dom) return client.close(4010, "Native windows require frames");
    return nativeSession(
      client,
      url,
      modern,
      () => sessions.get(key) === client,
    );
  }
  const preview = clipboardPreview(
    client,
    () => modern && !paused && sessions.get(key) === client,
  );
  const cdp = new WebSocket(url, {
    handshakeTimeout: 3000,
    perMessageDeflate: false,
  });
  let id = 0,
    width = 0,
    height = 0,
    streamID,
    lastFrame = 0,
    lastInput = 0,
    snapshot,
    metrics,
    hidden = false;
  const call = (method, params = {}) => {
    if (cdp.readyState !== WebSocket.OPEN) return;
    cdp.send(JSON.stringify({ id: ++id, method, params }));
    return id;
  };
  // Restrict zoom to this CDP target and the lifetime of this connection.
  // Chromium divides input coordinates by the emulation scale, so input
  // must still be expressed in the original window's coordinate space.
  let zoom = 100,
    original,
    changing,
    touch;
  function setZoom(percent) {
    if (
      !modern ||
      changing ||
      !width ||
      !height ||
      ![67, 75, 80, 90, 100, 110, 125, 150, 175, 200].includes(percent)
    )
      return;
    const base = original ?? { width, height };
    const scale = percent / 100;
    const id =
      percent === 100
        ? call("Emulation.clearDeviceMetricsOverride")
        : call("Emulation.setDeviceMetricsOverride", {
            mobile: false,
            deviceScaleFactor: 0,
            scale,
            width: Math.round(base.width / scale),
            height: Math.round(base.height / scale),
          });
    if (id) changing = { id, percent, base };
  }
  cdp.on("message", (raw) => {
    if (!changing && !touch) return;
    const { id, error } = JSON.parse(raw);
    // Query focus only after Chromium has dispatched the tap. A patch
    // queued before the click may still describe the previous editor.
    if (touch && id === touch.command) {
      capture.confirmTouch(touch.id);
      touch = null;
      return;
    }
    if (!changing || id !== changing.id) return;
    if (!error) {
      zoom = changing.percent;
      original = zoom === 100 ? null : changing.base;
      lastInput = Date.now();
      capture?.interact();
    }
    changing = null;
    if (client.readyState === 1)
      client.send(
        JSON.stringify({ type: "zoom", percent: zoom, failed: !!error }),
      );
  });
  // WebP keeps transparent Electron surfaces intact. Leave a lossless
  // option for text-heavy layouts and fall back on older Chromium builds.
  let quality = modern ? "balanced" : "lossless";
  function startVideo() {
    const fast = quality === "fast";
    streamID = call("Page.startScreencast", {
      ...(quality === "lossless"
        ? { format: "png" }
        : { format: "webp", quality: fast ? 72 : 84 }),
      maxWidth: fast ? 1440 : 2560,
      maxHeight: fast ? 1000 : 1800,
    });
  }
  const onSize = (w, h) => {
    width = w;
    height = h;
  };
  const video = dom ? null : frameQueue(client, modern, onSize);
  function frame({ data, metadata, sessionId }) {
    lastFrame = Date.now();
    video.push(data, metadata.deviceWidth, metadata.deviceHeight, true, () =>
      call("Page.screencastFrameAck", { sessionId }),
    );
  }
  // Some Electron windows stop producing frames while occluded.
  const fallback = dom
    ? null
    : setInterval(() => {
        if (snapshot || metrics || video.busy || Date.now() - lastFrame < 350)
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
    capture?.stop();
    video?.close();
    if (original || changing) call("Emulation.clearDeviceMetricsOverride");
    cdp.close();
  });
  cdp.on("error", () => cdp.terminate());
  cdp.on("close", () => client.close(4010, "Application disconnected"));
  cdp.on("open", () => {
    // Scope focus emulation to the connected CDP session. This keeps
    // Harness rendering behind the browser without raising the native window.
    call("Emulation.setFocusEmulationEnabled", { enabled: true });
    if (dom) {
      capture = domStream(cdp, client, onSize, modern);
      return;
    }
    startVideo();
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
        if (!error && lastFrame < snapshot.start) {
          lastFrame = Date.now();
          video.push(result.data, snapshot.w, snapshot.h, false);
        }
        snapshot = null;
      } else if (reply === streamID && streamID) {
        if (error) {
          if (quality === "lossless")
            client.close(4011, "Screencast unavailable");
          else {
            quality = "lossless";
            startVideo();
          }
        } else if (modern && client.readyState === 1)
          client.send(JSON.stringify({ type: "quality", quality }));
      }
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
    if (
      modern &&
      video &&
      m?.type === "quality" &&
      ["fast", "balanced", "lossless"].includes(m.quality)
    ) {
      if (quality !== m.quality) {
        quality = m.quality;
        call("Page.stopScreencast");
        startVideo();
      }
      return;
    }
    if (m?.type === "edit" && capture && width && height) {
      capture.interact();
      return capture.performEdit(m);
    }
    if (m?.type === "clipboard" && width && height) return preview(m.id);
    if (m?.type === "ack") return video?.ack(m.seq);
    if (m?.type === "zoom") return setZoom(m.percent);
    const command = input(
      m,
      original?.width ?? width,
      original?.height ?? height,
    );
    if (command) {
      if (m.type !== "mouseMoved" && m.type !== "leave") capture?.cancelEdit();
      if (original && m.type === "mouseWheel") {
        command[1].deltaX *= zoom / 100;
        command[1].deltaY *= zoom / 100;
      }
      const commandId = call(...command);
      if (capture && m.type === "mouseReleased" && commandId) {
        touch =
          Number.isSafeInteger(m.touchId) && m.touchId > 0
            ? { command: commandId, id: m.touchId }
            : null;
      }
      if (m.type !== "mouseMoved" || m.buttons) {
        lastInput = Date.now();
        capture?.interact();
      }
    }
  });
}
