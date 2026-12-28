import { clipboardPreview } from "./clipboard.js";
import { frameQueue } from "./frames.js";
import { WebSocket } from "ws";
import { input } from "./bridge.js";
import { domStream } from "./dom-stream.js";
import {
  metrics as deviceMetrics,
  viewportSize,
} from "../../public/viewport.js";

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
  // One CDP override per target. Keep the native bounds until BOTH
  // preferences have been reset, including across changes of aspect ratio.
  let zoom = 100,
    viewport = null,
    inputSize,
    original,
    changing,
    touch;
  function reply(type, failed) {
    if (client.readyState === 1)
      client.send(
        JSON.stringify(
          type === "zoom"
            ? { type, percent: zoom, failed }
            : { type, size: viewport, failed },
        ),
      );
  }
  function setMetrics(type, percent, size) {
    if (
      !modern ||
      !width ||
      !height ||
      ![67, 75, 80, 90, 100, 110, 125, 150, 175, 200].includes(percent)
    )
      return;
    const base = original ?? { width, height };
    const params = deviceMetrics(base, size, percent);
    if (
      changing ||
      (size &&
        (params.width * params.height > 3840 * 2160 ||
          Math.max(params.width, params.height) > 4096))
    )
      return reply(type, true);
    const id =
      percent === 100 && !size
        ? call("Emulation.clearDeviceMetricsOverride")
        : call("Emulation.setDeviceMetricsOverride", params);
    if (id) changing = { id, type, percent, base, size, params };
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
      viewport = changing.size;
      original = zoom === 100 && !viewport ? null : changing.base;
      inputSize = viewport ? changing.params : original;
      lastInput = Date.now();
      capture?.interact();
    }
    reply(changing.type, !!error);
    changing = null;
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
    if (m?.type === "zoom") return setMetrics("zoom", m.percent, viewport);
    if (m?.type === "viewport") {
      const size = m.size === null ? null : viewportSize(m.size);
      if (size !== undefined) setMetrics("viewport", zoom, size);
      return;
    }
    const command = input(
      m,
      inputSize?.width ?? width,
      inputSize?.height ?? height,
    );
    if (command) {
      if (m.type !== "mouseMoved" && m.type !== "leave") capture?.cancelEdit();
      if (original && !viewport && m.type === "mouseWheel") {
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
