import { networkInterfaces, homedir } from "node:os";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { privateIPv4, pairingOrigin } from "../../public/network.js";
import { relay } from "./server.js";

function address() {
  const candidates = Object.values(networkInterfaces())
    .flat()
    .filter(
      (n) => !n.internal && n.family === "IPv4" && privateIPv4(n.address),
    );
  if (candidates.length !== 1)
    throw Error(
      "Set LAN_IP to the trusted network interface, e.g. kitedock relay pairing 192.168.1.20",
    );
  return candidates[0].address;
}
export function startPairing(host) {
  const proxy = process.env.PAIRING_ORIGIN;
  if (proxy && (!pairingOrigin(proxy) || !proxy.startsWith("https://") || host))
    throw Error(
      "PAIRING_ORIGIN requires a canonical HTTPS origin and no IP argument",
    );
  const ip = proxy ? "127.0.0.1" : host || process.env.LAN_IP || address();
  const port = Number(process.env.LAN_PORT || 8080);
  if (!privateIPv4(ip) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("Set LAN_IP to a private IPv4 address and LAN_PORT to 1–65535");
  const origin = proxy || new URL("http://" + ip + ":" + port).origin;
  const dir = join(homedir(), ".kitedock");
  process.umask(0o077);
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const configured =
    process.env.KITEDOCK_ACCESS_PASSWORD ?? process.env.KITEDOCK_LAN_PASSWORD;
  const password = configured ?? randomBytes(16).toString("base64url");
  const server = relay({
    PUBLIC_ORIGIN: origin,
    KITEDOCK_AUTH: "pairing",
    KITEDOCK_DB: join(dir, "lan.sqlite"),
    KITEDOCK_ACCESS_PASSWORD: password,
  });
  server.once("error", (error) => {
    console.error(
      "Could not start pairing relay (" +
        error.code +
        "). Check LAN_IP and LAN_PORT.",
    );
    process.exitCode = 1;
  });
  server.listen(port, ip, () => {
    console.log(
      "KiteDock 配对码模式 · " +
        (proxy
          ? "HTTPS 反向代理 → " + ip + ":" + port
          : "仅限可信局域网，HTTP 传输未加密。") +
        "\n" +
        origin,
    );
    if (!configured) console.log("本次访问密码（重启更换） " + password);
    console.log("在 Mac 上配对  kitedock device login " + origin);
  });
}
