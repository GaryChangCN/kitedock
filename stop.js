import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const run = (command, ...args) =>
  execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
const file = fileURLToPath(new URL("server.js", import.meta.url));
let pid;
try {
  pid = run(
    "/usr/sbin/lsof",
    "-nP",
    "-t",
    "-iTCP@127.0.0.1:47831",
    "-sTCP:LISTEN",
  );
} catch {
  console.log("未找到正在运行的本机服务。");
  process.exit(0);
}
if (!/^\d+$/.test(pid)) throw Error("端口被多个进程占用");
const cmd = run("/bin/ps", "-p", pid, "-o", "comm=");
const args = run("/bin/ps", "-p", pid, "-o", "args=");
const cwd = run("/usr/sbin/lsof", "-a", "-p", pid, "-d", "cwd", "-Fn")
  .split("\n")
  .find((s) => s.startsWith("n"))
  ?.slice(1);
if (
  !cmd.endsWith("node") ||
  !/\bnode server\.js$/.test(args) ||
  !cwd ||
  realpathSync(cwd + "/server.js") !== realpathSync(file)
) {
  throw Error("服务身份不匹配，已取消停止操作");
}
process.kill(Number(pid), "SIGTERM");
console.log("已停止 Harness Mirror，桌面应用继续运行。");
