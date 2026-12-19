import { mkdir, stat, writeFile, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const day = 24 * 60 * 60 * 1000;
const stable = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

function newer(latest, current) {
  if (
    typeof latest !== "string" ||
    !stable.test(latest) ||
    !stable.test(current)
  )
    return false;
  const parts = current.split(".").map(Number);
  for (const [i, n] of latest.split(".").map(Number).entries())
    if (n !== parts[i]) return n > parts[i];
  return false;
}

// The timestamp also rate-limits failures. Never send device or relay metadata.
export async function checkUpdate(
  current,
  {
    directory = join(homedir(), ".kitedock"),
    request = fetch,
    notify = console.error,
    signal,
  } = {},
) {
  const marker = join(directory, "last-update-check");
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    try {
      // Filesystem timestamps can be a fraction of a millisecond ahead
      // of Date.now(). Allow minor clock skew without a second request.
      const age = Date.now() - (await stat(marker)).mtimeMs;
      if (age > -60000 && age < day) return;
      await unlink(marker);
    } catch (error) {
      if (error.code !== "ENOENT") return;
    }
    await writeFile(marker, "", { flag: "wx", mode: 0o600 });
    const timeout = AbortSignal.timeout(3500);
    const response = await request(
      "https://registry.npmjs.org/kitedock/latest",
      {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        redirect: "error",
      },
    );
    if (!response.ok) return;
    const { version } = await response.json();
    if (!signal?.aborted && newer(version, current))
      notify(
        "KiteDock 有新版本 " +
          current +
          " → " +
          version +
          "。结束共享后运行 npm install -g kitedock@latest，再重新启动共享。",
      );
  } catch {
    // Offline, read-only home, another client checking, or invalid metadata.
  }
}

export function watchUpdates(current) {
  if (!process.stderr.isTTY || process.env.CI || process.env.NO_UPDATE_NOTIFIER)
    return () => {};
  const controller = new AbortController();
  const check = () => checkUpdate(current, { signal: controller.signal });
  check();
  const timer = setInterval(check, day).unref();
  return () => {
    clearInterval(timer);
    controller.abort();
  };
}
