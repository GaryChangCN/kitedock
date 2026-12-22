import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
async function readText() {
  const { stdout } = await run("/usr/bin/pbpaste", ["-Prefer", "txt"], {
    env: { LANG: "en_US.UTF-8" },
    timeout: 5000,
    maxBuffer: 128 * 1024,
  });
  return stdout;
}

// One explicit preview per request. Never watch, cache, or log pasteboard data.
export function clipboardPreview(client, active, read = readText) {
  let pending = false;
  return async (id) => {
    if (!Number.isSafeInteger(id) || id <= 0 || pending || !active()) return;
    pending = true;
    const reply = { type: "clipboard", id };
    try {
      const text = await read();
      if (text.length > 32768) reply.error = "large";
      else reply.text = text;
    } catch (error) {
      reply.error =
        error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "large" : "failed";
    } finally {
      pending = false;
    }
    if (active() && client.readyState === 1) client.send(JSON.stringify(reply));
  };
}
