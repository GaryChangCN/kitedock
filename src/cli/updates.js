import { execFileSync, execFile } from "node:child_process";
import {
  mkdir,
  stat,
  writeFile,
  unlink,
  realpath,
  readFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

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

const registry = "https://registry.npmjs.org";
async function latestVersion(request, ms, signal) {
  const timeout = AbortSignal.timeout(ms);
  const response = await request(registry + "/kitedock/latest", {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    redirect: "error",
  });
  if (!response.ok) throw Error("Registry unavailable");
  const { version } = await response.json();
  if (typeof version !== "string" || !stable.test(version))
    throw Error("Invalid stable version");
  return version;
}

// An explicit update bypasses the daily reminder and never restarts a share.
export async function updateCLI(
  current,
  {
    checkOnly = false,
    request = fetch,
    run = execFileSync,
    log = console.log,
  } = {},
) {
  let version;
  try {
    version = await latestVersion(request, 10000);
  } catch {
    throw Error("无法从 npm 官方仓库获取最新稳定版本，请检查网络后重试。");
  }
  if (!newer(version, current)) {
    log(
      "KiteDock " + current + " 无需更新，npm 最新稳定版为 " + version + "。",
    );
    return;
  }
  log("KiteDock " + current + " → " + version);
  if (checkOnly) {
    log("运行 kitedock update 安装更新。");
    return;
  }
  try {
    run(
      "npm",
      [
        "install",
        "--global",
        "kitedock@" + version,
        "--registry=" + registry,
        "--ignore-scripts",
      ],
      { stdio: "inherit" },
    );
  } catch {
    throw Error(
      "安装失败，请检查 npm 和全局安装目录的写入权限，或手动运行 npm install -g kitedock@" +
        version +
        " --registry=" +
        registry,
    );
  }
  log(
    "已全局安装 KiteDock " +
      version +
      "。运行 kitedock --version 核对版本。正在运行的共享需重新启动才会使用新版。",
  );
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
    const version = await latestVersion(request, 3500, signal);
    if (!signal?.aborted && newer(version, current))
      notify(
        "KiteDock 有新版本 " +
          current +
          " → " +
          version +
          "。运行 kitedock update 更新，然后重新启动共享。",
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

// Web updates are limited to the running global npm installation. Never
// accept a registry, package, executable, path or version from the relay.
export async function updateService(
  current,
  {
    request = fetch,
    run = promisify(execFile),
    installation = dirname(
      fileURLToPath(new URL("../../cli.js", import.meta.url)),
    ),
  } = {},
) {
  const version = await latestVersion(request, 10000);
  if (!newer(version, current)) return "current";
  const npm = join(dirname(process.execPath), "npm");
  const { stdout } = await run(npm, ["root", "--global"], { timeout: 10000 });
  const root = join(stdout.trim(), "kitedock");
  if ((await realpath(root)) !== root || root !== installation)
    throw Error("Global npm install required");
  await run(
    npm,
    [
      "install",
      "--global",
      "kitedock@" + version,
      "--registry=" + registry,
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ],
    { timeout: 100000 },
  );
  if (
    JSON.parse(await readFile(join(root, "package.json"), "utf8")).version !==
    version
  )
    throw Error("Version mismatch");
  return "updated";
}
