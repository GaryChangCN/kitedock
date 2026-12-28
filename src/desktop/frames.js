// Reuse identical runs of encoded bytes without decoding screenshots or
// changing alpha. Only the immediately preceding *sent* frame is a reference.
export function encodeFrame(bytes, previous) {
  const full = { payload: bytes };
  if (!previous || bytes.length < 4096) return full;
  const limit = Math.min(previous.length, bytes.length);
  const ranges = [],
    parts = [];
  let from = 0,
    saved = 0;
  for (let i = 0; i + 1024 <= limit; i += 1024) {
    if (!bytes.subarray(i, i + 1024).equals(previous.subarray(i, i + 1024)))
      continue;
    if (from === i && ranges.length) ranges[ranges.length - 1] += 1024;
    else {
      if (ranges.length >= 128) return full;
      if (i > from) parts.push(bytes.subarray(from, i));
      ranges.push(i, 1024);
    }
    from = i + 1024;
    saved += 1024;
  }
  if (saved < 2048) return full;
  parts.push(bytes.subarray(from));
  return { payload: Buffer.concat(parts), reuse: ranges };
}

// ACKs here refer to the viewer, independent of Chromium's screencast ACK.
// Queue at most one unsent frame, so a slow receiver still gets the final pose.
export function frameQueue(client, modern, onSize, canZoom = true) {
  const flying = new Map();
  let queued,
    last,
    timer,
    ackTimer,
    closed = false,
    seq = 0,
    outstanding = 0,
    next = 0;
  let windowSize = modern ? 4 : 1,
    baseline = Infinity;
  // Heartbeat messages can still arrive if the browser image decoder
  // stalls. Reconnect instead of keeping a permanently full frame queue.
  function watchAcks() {
    clearTimeout(ackTimer);
    if (!flying.size || closed) return;
    ackTimer = setTimeout(() => {
      if (!closed && flying.size && client.readyState === 1)
        client.close(4011, "Frame acknowledgement timeout");
    }, 30000);
  }
  function drain() {
    clearTimeout(timer);
    if (
      closed ||
      !queued ||
      client.readyState !== 1 ||
      flying.size >= windowSize
    )
      return;
    if (client.bufferedAmount > 256 * 1024 || Date.now() < next) {
      timer = setTimeout(drain, Math.max(5, next - Date.now()));
      return;
    }
    const { bytes, width, height, premultiplied, release } = queued;
    const same =
      last &&
      last.width === width &&
      last.height === height &&
      last.premultiplied === premultiplied;
    if (same && last.bytes.equals(bytes)) {
      queued = null;
      release?.();
      return;
    }
    const { payload, reuse } =
      modern && same ? encodeFrame(bytes, last.bytes) : { payload: bytes };
    if (outstanding && outstanding + payload.length > 768 * 1024) return;
    last = { bytes, width, height, premultiplied };
    queued = null;
    const id = ++seq;
    onSize(width, height);
    if (modern || !same)
      client.send(
        JSON.stringify({
          width,
          height,
          premultiplied,
          ...(!canZoom && { canZoom: false }),
          ...(modern
            ? { seq: id, reuse, canClipboard: true, canResize: true }
            : {}),
        }),
      );
    flying.set(id, { at: Date.now(), size: payload.length });
    if (flying.size === 1) watchAcks();
    outstanding += payload.length;
    next = Date.now() + 32;
    client.send(payload);
    release?.();
  }
  return {
    push(data, width, height, premultiplied, release) {
      if (closed || !data || !(width > 0 && height > 0)) return release?.();
      queued?.release?.();
      queued = {
        bytes: Buffer.isBuffer(data) ? data : Buffer.from(data, "base64"),
        width,
        height,
        premultiplied,
        release,
      };
      drain();
    },
    ack(id) {
      if (!modern) id = flying.keys().next().value;
      const sent = flying.get(id);
      if (!sent) return;
      flying.delete(id);
      watchAcks();
      outstanding -= sent.size;
      if (modern) {
        const elapsed = Date.now() - sent.at;
        baseline = Math.min(elapsed, baseline + 1);
        if (elapsed > Math.max(250, baseline * 1.6))
          windowSize = Math.max(1, windowSize - 1);
        else if (elapsed <= baseline + 50)
          windowSize = Math.min(4, windowSize + 1);
      }
      drain();
    },
    get busy() {
      return !!queued || !!flying.size;
    },
    close() {
      closed = true;
      clearTimeout(timer);
      clearTimeout(ackTimer);
      queued = last = null;
      flying.clear();
    },
  };
}
