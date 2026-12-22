import { gzip, gunzip } from "node:zlib";
import { promisify } from "node:util";
import { digest } from "./auth.js";

export const progressProtocol = "kitedock.dom.v3";
export const snapshotProtocol = "kitedock.dom.v4";
const compress = promisify(gzip),
  expand = promisify(gunzip);
const maxPatch = 16 * 1024 * 1024;
let optimizing = 0;

// Only the first large snapshot is repacked. The relay keeps no cross-session
// cache. Send the original compressed bytes if busy or the patch is unfamiliar.
async function optimizeSnapshot(data, knownStyle) {
  if (optimizing >= 2) return data;
  optimizing++;
  try {
    const raw = await expand(data.subarray(5), { maxOutputLength: maxPatch });
    const patch = JSON.parse(raw.toString());
    if (
      patch.type !== "dom" ||
      !patch.root ||
      typeof patch.css !== "string" ||
      patch.css.length < 32768
    )
      return data;
    patch.cssDigest = digest(patch.css);
    if (knownStyle === patch.cssDigest) delete patch.css;
    const json = JSON.stringify(patch);
    if (Buffer.byteLength(json) > maxPatch) return data;
    const bytes = await compress(json, { level: 6 });
    return bytes.length + 5 < data.length
      ? Buffer.concat([data.subarray(0, 5), bytes])
      : data;
  } catch {
    return data;
  } finally {
    optimizing--;
  }
}

export function send(dst, data, binary) {
  if (dst?.readyState !== 1) return;
  if (dst.bufferedAmount > maxPatch) return dst.close(4011, "Backpressure");
  dst.send(data, { binary });
}

export function forwardDesktop(src, dst) {
  let firstDOM =
    dst.protocol === progressProtocol || dst.protocol === snapshotProtocol;
  let backlog,
    pendingBytes = 0;
  function snapshot(data) {
    if (dst.readyState !== 1) return;
    if (data.length <= 32768) return send(dst, data, true);
    for (let offset = 0; offset < data.length; offset += 32768) {
      const header = Buffer.alloc(9);
      header[4] = 6;
      header.writeUInt32BE(data.length, 5);
      send(
        dst,
        Buffer.concat([header, data.subarray(offset, offset + 32768)]),
        true,
      );
    }
  }
  src.on("message", (data, binary) => {
    if (src.readyState !== 1 || dst.readyState !== 1) return;
    if (backlog) {
      pendingBytes += data.length;
      if (pendingBytes > maxPatch || backlog.length >= 512)
        return dst.close(4011, "Backpressure");
      backlog.push([data, binary]);
      return;
    }
    if (
      firstDOM &&
      binary &&
      data.length > 32768 &&
      data.readUInt32BE(0) === 0 &&
      data[4] === 1
    ) {
      firstDOM = false;
      if (dst.protocol === progressProtocol) return snapshot(data);
      // ws can deliver multiple messages in the same read. Never allow a
      // subsequent mutation or image to overtake the asynchronous snapshot.
      backlog = [];
      optimizeSnapshot(data, dst.knownStyle).then((bytes) => {
        snapshot(bytes);
        for (const [chunk, isBinary] of backlog) send(dst, chunk, isBinary);
        backlog = null;
      });
      return;
    }
    if (binary || data.length > 4096) firstDOM = false;
    send(dst, data, binary);
  });
}
