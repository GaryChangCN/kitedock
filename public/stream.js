import { mirrorDOM } from "./dom.js";
import { domDecoder } from "./images.js";
import { renderer, restoreFrame } from "./renderer.js";
import { tabId } from "./workspace.js";

export function stopStream(tile) {
  clearTimeout(tile.deadline);
  tile.socket?.close();
  tile.socket = null;
  tile.live = false;
  tile.mirror?.clear();
  tile.mirror = null;
  tile.display?.clear();
  tile.surface.hidden = tile.frame.hidden = tile.canvas.hidden = true;
}

// Each tab owns its decoder, image cache, frame history and transport.
// Focus can move between live tiles while a packet is still decoding.
export function openStream(
  tile,
  {
    viewerId,
    recovering,
    cached,
    saveStyle,
    progress,
    resize,
    activity,
    ready,
    update,
    closed,
  },
) {
  const { tab, frame, canvas } = tile;
  const { mode } = tab;
  const target = tabId(tab);
  Object.assign(tile, {
    canPause: false,
    canClipboard: false,
    canEdit: false,
    editor: null,
    canZoom: false,
    editorFocused: false,
    canConfirmTouch: false,
    remoteZoom: 100,
    quality: null,
  });
  function size(width, height) {
    if (tile.live && tile.width === width && tile.height === height) return;
    tile.width = width;
    tile.height = height;
    resize();
  }
  function rendered(packet) {
    if (!tile.live) {
      tile.live = true;
      clearTimeout(tile.deadline);
      tile.surface.hidden = false;
      canvas.hidden = mode !== "frames";
      frame.hidden = mode !== "dom";
      ready();
    }
    update(packet);
  }
  const path = "/mirror/" + target + "/" + mode;
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const modern = mode === "frames" || typeof DecompressionStream === "function";
  const protocols = modern
    ? mode === "dom"
      ? ["kitedock.v2", "kitedock.dom.v3", "kitedock.dom.v4"]
      : ["kitedock.v2"]
    : [];
  protocols.push(
    (recovering ? "kitedock.resume." : "kitedock.viewer.") + viewerId,
  );
  const ws = (tile.socket = new WebSocket(
    protocol + "//" + location.host + path,
    protocols,
  ));
  progress("正在连接中继服务器…", "中继连接超时，请检查网络后重试。");
  ws.onopen = () => {
    if (ws !== tile.socket) return;
    if (cached && ws.protocol === "kitedock.dom.v4")
      ws.send("dom:css:" + cached.digest);
    progress(
      "中继已连接，等待被控电脑响应…",
      "等待被控电脑超时，请确认客户端仍在共享。",
    );
  };
  ws.binaryType = "arraybuffer";
  let meta,
    previous,
    drawn = 0,
    ordered = Promise.resolve();
  let lastReceipt = -Infinity;
  const decode = domDecoder((received, total) => {
    if (tile.socket !== ws || ws.readyState !== 1 || tile.live) return;
    const now = performance.now();
    if (
      ws.protocol === "kitedock.dom.v4" &&
      (now - lastReceipt >= 1000 || received === total)
    ) {
      ws.send("dom:progress");
      lastReceipt = now;
    }
    progress(
      received === total
        ? "首帧已收到，正在还原页面…"
        : "正在接收 DOM 首帧 · " +
            Math.floor((received / total) * 100) +
            "%（" +
            Math.ceil(total / 1024) +
            " KB）",
      received === total
        ? "DOM 首帧解压超时，请重试或切换到画面流。"
        : "DOM 首帧接收超时，请检查网络或切换到画面流。",
    );
  });
  ws.onmessage = ({ data }) => {
    if (tile.socket !== ws) return;
    activity();
    if (mode === "dom") {
      ordered = ordered
        .then(async () => {
          if (tile.socket !== ws) return;
          const packet = await decode(data);
          if (tile.socket !== ws || !packet) return;
          if (packet instanceof ArrayBuffer) tile.mirror?.image(packet);
          else await receive(packet);
        })
        .catch(() => ws.close(4012, "Invalid DOM stream"));
    } else {
      try {
        const packet = typeof data === "string" ? JSON.parse(data) : data;
        receive(packet).catch(() => ws.close(4011, "Invalid frame stream"));
      } catch {
        ws.close(4011, "Invalid frame metadata");
      }
    }
  };
  async function receive(packet) {
    if (!(packet instanceof ArrayBuffer)) {
      if (packet.type === "desktopReady") {
        progress(
          "被控电脑已响应，等待应用首帧…",
          "应用未返回首帧，请检查应用窗口或切换到画面流。",
        );
        return;
      }
      if (packet.type === "dom") {
        size(packet.width, packet.height);
        try {
          if (packet.root) {
            if (
              ws.protocol === "kitedock.dom.v4" &&
              typeof packet.cssDigest === "string" &&
              /^[\w-]{43}$/.test(packet.cssDigest)
            ) {
              if (packet.css === undefined) {
                if (!cached || packet.cssDigest !== cached.digest)
                  throw Error("Missing snapshot styles");
                packet.css = cached.css;
              }
              if (typeof packet.css === "string")
                saveStyle({
                  target,
                  digest: packet.cssDigest,
                  css: packet.css,
                });
            }
            progress(
              "首帧已解压，正在绘制桌面…",
              "DOM 绘制超时，请重试或切换到画面流。",
            );
            tile.mirror?.clear();
            tile.canPause = packet.canPause === true;
            tile.canClipboard = packet.canClipboard === true;
            tile.canEdit = packet.canEdit === true;
            tile.canZoom = packet.canZoom === true;
            tile.mirror = mirrorDOM(frame);
            tile.canConfirmTouch = packet.canConfirmTouch === true;
            ws.send('{"type":"images","version":1,"previews":1}');
          }
          tile.mirror.apply(packet);
          tile.editor = packet.editor ?? null;
          if (packet.focused !== undefined) {
            tile.editorFocused = !!tile.mirror.focusedEditor(packet.focused);
          }
          rendered(packet);
        } catch {
          ws.close(4012, "Unable to render DOM");
        }

        return;
      }
      if (packet.type === "quality") tile.quality = packet.quality;
      if (packet.type === "zoom" && Number.isFinite(packet.percent))
        tile.remoteZoom = packet.percent;
      if (packet.width && packet.height) {
        meta = packet;
        tile.canZoom = !!meta.seq && meta.canZoom !== false;
        tile.canClipboard = meta.canClipboard === true;
      }
      update(packet);
      return;
    }
    const { seq, reuse, width: w, height: h, premultiplied: stream } = meta;
    let bitmap;
    try {
      previous = restoreFrame(packet, previous, reuse);
      bitmap = await createImageBitmap(
        new Blob([previous], {
          type: previous[0] === 0x52 ? "image/webp" : "image/png",
        }),
        {
          premultiplyAlpha: stream ? "none" : "premultiply",
        },
      );
      if (ws !== tile.socket || (seq && seq <= drawn)) return;
      if (seq) drawn = seq;
      size(w, h);
      if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
      }
      tile.display ??= renderer(canvas);
      tile.display.draw(bitmap, stream);
      rendered(null);
    } catch {
      ws.close(4011, "Frame unavailable");
    } finally {
      bitmap?.close();
      if (ws === tile.socket && ws.readyState === 1)
        ws.send(JSON.stringify({ type: "ack", seq }));
    }
  }
  ws.onclose = (e) => {
    if (tile.socket === ws) closed(e);
  };
}
