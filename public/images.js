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
export function domDecoder() {
  const parts = new Map();
  return async function decode(data) {
    if (typeof data === "string") return JSON.parse(data);
    const header = new DataView(data);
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
      return JSON.parse(await new Blob(chunks).text());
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
