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
