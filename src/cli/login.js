import { pairingOrigin } from "../../public/network.js";
import { labelHeaders, validLabel } from "../shared/label.js";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  renameSync,
  rmSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const directory = join(homedir(), ".kitedock");
const file = join(directory, "device.json");
export function origin(input, allowPairing = false) {
  const url = new URL(input);
  if (
    (url.protocol !== "https:" &&
      !(allowPairing && pairingOrigin(url.origin))) ||
    ![url.origin, url.origin + "/"].includes(input)
  )
    throw Error(
      "Use HTTPS, or an explicit http://private-IPv4:port LAN address.",
    );
  return url.origin;
}

function valid(d) {
  return (
    d &&
    /^kd_[a-f0-9]{32}$/.test(d.id) &&
    /^[\w-]{43}$/.test(d.key) &&
    /^[a-zA-Z0-9_-]{1,39}$/.test(d.login) &&
    validLabel(d.label)
  );
}
export function credentials() {
  if (process.platform !== "win32" && statSync(file).mode & 0o077)
    throw Error("Unsafe key permissions");
  const d = JSON.parse(readFileSync(file, "utf8"));
  if (d?.provider === "lan") d.provider = "pairing";
  if (
    !valid(d) ||
    origin(d.server, d.provider === "pairing") !== d.server ||
    (d.provider === "pairing" && !pairingOrigin(d.server))
  )
    throw Error("Invalid profile");
  return d;
}
async function post(server, path, headers) {
  return fetch(server + "/api/cli/" + path, {
    method: "POST",
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(35000),
  });
}
const errors = {
  invalid_label:
    "Use 1–40 letters (including Chinese), numbers, spaces, dots, _ or -.",
  denied: "Microsoft denied access or this account is not on the allowlist.",
  label_taken: "Device name already in use. Choose another name.",
  device_flow_disabled:
    "Enable public client flows in the Microsoft app registration.",
  rate_limit: "Too many login requests. Wait a minute and try again.",
  expired: "Sign-in expired. Run kitedock device login again.",
};
const fail = (reason) => {
  console.error(reason);
  process.exitCode = 1;
};
// Never open arbitrary URLs supplied by a relay. Personal and work accounts
// can receive different instructions from Microsoft for the same grant type.
export function verificationPage(uri) {
  if (uri === undefined) return "https://www.microsoft.com/link"; // v0.4.0 consumer relay
  if (
    typeof uri !== "string" ||
    !/^https:\/\/(?:www\.)?microsoft\.com\/(?:link|devicelogin)\/?$/i.test(uri)
  )
    throw Error("Unsupported Microsoft verification page");
  return uri;
}

export async function authorize(server, label, show, sleep = wait) {
  let response = await post(server, "begin", labelHeaders(label));
  let data = await response.json();
  if (!response.ok) return fail(errors[data.error] || "Cannot start pairing.");
  const pairing = ["pairing", "lan"].includes(data.provider);
  if (pairing && !pairingOrigin(server))
    return fail("Pairing requires HTTPS or a private IPv4 address.");
  if (!pairing && data.provider !== "microsoft")
    return fail("Unsupported login method. Check the KiteDock server version.");
  const { handle, code, expires } = data;
  if (
    !/^[\w-]{43}$/.test(handle) ||
    typeof code !== "string" ||
    !/^[A-Z0-9-]{6,16}$/.test(code) ||
    !Number.isFinite(expires)
  )
    throw Error();
  const deadline = Date.now() + Math.min(expires, 900) * 1000;
  const interval = pairing
    ? 2000
    : Math.max(5, Number(data.interval) || 5) * 1000;
  if (pairing && !/^\d{8}$/.test(code)) throw Error("Invalid pairing code");
  show(
    code,
    pairing ? server + "/pair" : verificationPage(data.verification_uri),
    pairing,
  );
  while (Date.now() < deadline) {
    await sleep(interval);
    if (Date.now() >= deadline) break;
    try {
      response = await post(server, "poll", {
        Authorization: "Bearer " + handle,
      });
    } catch (error) {
      // Keep the original device grant while the user completes verification.
      // Never retry certificate errors or start another authorization here.
      if (
        error.name === "TimeoutError" ||
        [
          "UND_ERR_CONNECT_TIMEOUT",
          "UND_ERR_SOCKET",
          "ECONNRESET",
          "EAI_AGAIN",
          "ETIMEDOUT",
          "ENETUNREACH",
        ].includes(error.cause?.code)
      )
        continue;
      throw error;
    }
    if ([502, 503, 504, 522, 524].includes(response.status)) {
      await response.body?.cancel();
      continue;
    }
    data = await response.json();
    if (response.status === 202) continue;
    if (response.status !== 200 || !valid(data))
      return fail(
        errors[data.error] || "Sign-in failed. Check server configuration.",
      );
    return {
      server,
      provider: pairing ? "pairing" : "microsoft",
      id: data.id,
      label: data.label,
      key: data.key,
      login: data.login,
    };
  }
  fail(errors.expired);
}
function unchanged(previous) {
  const current = credentials();
  return current.server === previous.server && current.key === previous.key;
}

export async function login(v, ask) {
  let server;
  try {
    server = origin(v.server, true);
  } catch {
    return fail(
      "Use HTTPS, or an explicit http://private-IPv4:port LAN address.",
    );
  }
  if (server.startsWith("http://"))
    console.warn(
      "LAN HTTP is unencrypted. Only use a trusted private network.",
    );
  const previous = existsSync(file) ? credentials() : undefined;
  const label =
    v.device ?? previous?.label ?? "desktop-" + randomBytes(3).toString("hex");
  if (!validLabel(label)) return fail(errors.invalid_label);
  mkdirSync(directory, { mode: 0o700, recursive: true });
  if (process.platform !== "win32" && statSync(directory).mode & 0o077)
    return fail("Restrict ~/.kitedock to its owner (chmod 700).");
  if (previous) {
    if (!ask || previous.server === server)
      return fail(
        "Already paired with " +
          previous.server +
          ". Run kitedock device logout first, or kitedock device logout --local if offline.",
      );
    const answer = await ask(
      "Switch " +
        previous.server +
        " → " +
        server +
        " after sign-in?\n" +
        "Stop any active sharing first (kitedock control stop). The old device will not be revoked. [y/N] ",
    );
    if (!/^(y|yes)$/i.test(answer))
      return fail("Switch cancelled. Pairing unchanged.");
  }
  const d = await authorize(server, label, (code, link, pairing) => {
    if (!pairing && server.startsWith("http://"))
      throw Error("Microsoft login requires HTTPS");
    console.log(
      "Pairing " +
        label +
        " with " +
        server +
        "\nOpen " +
        link +
        " and enter " +
        code +
        (pairing
          ? "\nUse the relay access password in the browser. The code expires in 5 minutes."
          : "\nConfirm the OAuth app belongs to your trusted server. Never share this code."),
    );
    if (!v["no-open"] && process.platform === "darwin")
      execFile("open", [link], () => {});
  });
  if (!d) return;
  const next = previous ? file + "." + randomBytes(12).toString("hex") : file;
  try {
    writeFileSync(next, JSON.stringify(d) + "\n", { flag: "wx", mode: 0o600 });
    if (previous) {
      try {
        if (!unchanged(previous)) throw Error("Pairing changed");
        renameSync(next, file);
      } finally {
        rmSync(next, { force: true });
      }
    }
  } catch {
    await post(server, "logout", {
      "X-Mirror-Device": d.id,
      Authorization: "Bearer " + d.key,
    }).catch(() => {});
    return fail(
      "Could not save credentials. Check the device list on your server.",
    );
  }
  console.log(
    "Paired " + d.label + ". Run kitedock to select which apps to share.",
  );
}
export async function rename(label) {
  const d = credentials();
  if (!validLabel(label)) return fail(errors.invalid_label);
  const next = file + "." + randomBytes(12).toString("hex");
  writeFileSync(next, JSON.stringify({ ...d, label }) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  try {
    const res = await post(d.server, "rename", {
      "X-Mirror-Device": d.id,
      Authorization: "Bearer " + d.key,
      ...labelHeaders(label),
    });
    if (res.status === 409) return fail(errors.label_taken);
    if (res.status === 403)
      return fail(
        "Device not authorized. Check the pairing or update the server.",
      );
    if (!res.ok || (await res.json()).label !== label)
      return fail("Rename failed. Check your server version.");
    if (credentials().key !== d.key)
      return fail("Pairing changed. Check kitedock status.");
    renameSync(next, file);
    console.log("Device renamed to " + label + ". No restart needed.");
  } finally {
    rmSync(next, { force: true });
  }
}
export async function logout({ local = false } = {}) {
  if (!existsSync(file)) {
    console.log("Not paired.");
    return;
  }
  if (local) {
    unlinkSync(file);
    console.log(
      "Local pairing removed. The device was not revoked on the server.",
    );
    return;
  }
  const d = credentials();
  const res = await post(d.server, "logout", {
    "X-Mirror-Device": d.id,
    Authorization: "Bearer " + d.key,
  }).catch(() => null);
  if (!res || (!res.ok && res.status !== 403))
    return fail(
      "Could not revoke device. Local pairing kept. Retry or use kitedock device logout --local to forget it without server revocation.",
    );
  if (!unchanged(d)) return fail("Pairing changed. Check kitedock status.");
  unlinkSync(file);
  console.log(
    res.ok
      ? "Device revoked."
      : "Server refused the device. Local credentials removed. Check the web device list.",
  );
}
