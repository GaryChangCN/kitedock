// Ordered DOM socket only. Both peers touch the same LRU, even for stale
// revisions. A cache hit carries just the header (node, revision, SHA-256).
export const headerSize = 40;
export const maxBytes = 2 * 1024 * 1024;
export function imageCache() {
  const entries = new Map();
  let bytes = 0;
  return {
    get(hash) {
      const entry = entries.get(hash);
      if (entry) {
        entries.delete(hash);
        entries.set(hash, entry);
        return entry.value;
      }
    },
    put(hash, size, value) {
      while (entries.size >= 256 || bytes + size > 16 * 1024 * 1024) {
        const oldest = entries.keys().next().value;
        bytes -= entries.get(oldest).size;
        entries.delete(oldest);
      }
      bytes += size;
      entries.set(hash, { size, value });
    },
    clear() {
      entries.clear();
      bytes = 0;
    },
  };
}

// Two independent, ordered binary streams: ordinary images and live previews.
// A compressed DOM packet is decoded before subsequent messages are applied.
export function domDecoder(onProgress) {
  const parts = new Map();
  let snapshot,
    received = 0;
  let width, height;
  function parse(text) {
    const packet = JSON.parse(text);
    if (packet?.type !== "dom") return packet;
    // Some hosts briefly report a 1x1 viewport during preview capture.
    // Preserve ordered edits without scaling that single pixel to fill the viewer.
    if (
      packet.width === 1 &&
      packet.height === 1 &&
      !packet.root &&
      width &&
      height
    ) {
      packet.width = width;
      packet.height = height;
      // Keep the last preview geometry until capture returns to normal.
      delete packet.previews;
    } else {
      width = packet.width;
      height = packet.height;
    }
    return packet;
  }
  return async function decode(data) {
    if (typeof data === "string") return parse(data);
    let header = new DataView(data);
    if (header.getUint32(0) === 0 && header.getUint8(4) === 6) {
      const total = header.getUint32(5);
      const size = data.byteLength - 9;
      if (
        !onProgress ||
        total > 16 * 1024 * 1024 ||
        total <= 32768 ||
        size !== Math.min(32768, total - received) ||
        (snapshot && snapshot.length !== total)
      )
        throw Error("Invalid DOM snapshot size");
      snapshot ??= new Uint8Array(total);
      snapshot.set(new Uint8Array(data, 9), received);
      received += size;
      onProgress(received, total);
      if (received < total) return null;
      data = snapshot.buffer;
      snapshot = null;
      received = 0;
      header = new DataView(data);
      if (header.getUint32(0) !== 0 || header.getUint8(4) !== 1)
        throw Error("Expected compressed DOM snapshot");
    }
    if (header.getUint32(0) !== 0) return data;
    const kind = header.getUint8(4);
    if (kind === 1) {
      const reader = new Blob([new Uint8Array(data, 5)])
        .stream()
        .pipeThrough(new DecompressionStream("gzip"))
        .getReader();
      let size = 0;
      const chunks = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 16 * 1024 * 1024) {
          await reader.cancel();
          throw Error("Oversized patch");
        }
        chunks.push(value);
      }
      return parse(await new Blob(chunks).text());
    }
    if (kind < 2 || kind > 5 || data.byteLength <= 5)
      throw Error("Unexpected chunk");
    const channel = kind >> 1;
    const entry = parts.get(channel) ?? { size: 0, chunks: [] };
    entry.size += data.byteLength - 5;
    if (entry.size > maxBytes + headerSize || entry.chunks.length >= 48)
      throw Error("Image too large");
    entry.chunks.push(new Uint8Array(data, 5));
    if (!(kind & 1)) {
      parts.set(channel, entry);
      return null;
    }
    parts.delete(channel);
    return new Blob(entry.chunks).arrayBuffer();
  };
}
