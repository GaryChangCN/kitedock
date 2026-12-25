import { execFileSync, execFile } from "node:child_process";
import { realpath, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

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
async function latestVersion(request, ms) {
  const timeout = AbortSignal.timeout(ms);
  const response = await request(registry + "/kitedock/latest", {
    signal: timeout,
    redirect: "error",
  });
  if (!response.ok) throw Error("Registry unavailable");
  const { version } = await response.json();
  if (typeof version !== "string" || !stable.test(version))
    throw Error("Invalid stable version");
  return version;
}

// An explicit CLI update never interrupts the running background service.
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
      "。运行 kitedock --version 核对版本。运行 kitedock service restart 让后台服务使用新版，投屏会短暂断开。",
  );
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
