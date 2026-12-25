import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "kd-cli-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, ".kitedock");
  mkdirSync(dir, { mode: 0o700 });
  const file = join(dir, "device.json");
  const profile = {
    server: "https://old.example.org",
    provider: "microsoft",
    label: "Office",
    login: "person",
    id: "kd_" + "a".repeat(32),
    key: "b".repeat(43),
  };
  writeFileSync(file, JSON.stringify(profile), { mode: 0o600 });
  const mock = join(home, "mock.mjs");
  writeFileSync(
    mock,
    `
    import { appendFileSync } from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import timers from "node:timers/promises";
    const delay = timers.setTimeout; timers.setTimeout = (ms, ...args) => delay(ms === 5000 ? 1 : ms, ...args);
    syncBuiltinESMExports();
    globalThis.fetch = async (url, options) => {
      appendFileSync(process.env.HOME + "/requests", url + "\\n");
      if (process.env.MODE === "offline") throw Error("offline");
      if (url.endsWith("/logout")) return new Response(null,{status:Number(process.env.MODE)});
      if (url.endsWith("/begin")) return Response.json({
        provider: "microsoft", code: "EXAMPLE", handle: "c".repeat(43), expires: 60
      });
      if (process.env.MODE === "denied") return Response.json({error:"denied"}, {status:403});
      return Response.json({
        label:"Office", login:"new", id:"kd_"+"d".repeat(32), key:"e".repeat(43)
      });
    };
  `,
  );
  const run = (mode, ...args) =>
    spawnSync(process.execPath, ["--import", mock, ...args], {
      encoding: "utf8",
      timeout: 10000,
      env: { ...process.env, HOME: home, USERPROFILE: home, MODE: mode },
    });
  return { dir, file, profile, home, run, requests: join(home, "requests") };
}

test("offline logout is explicit, local-only and idempotent", (t) => {
  const { run, file, profile, requests } = fixture(t);
  assert.equal(
    run("offline", "cli.js", "login", "new.example.org", "--local").status,
    1,
  );
  assert.equal(
    run("offline", "cli.js", "logout", "--local", "--server", "new.example.org")
      .status,
    1,
  );
  assert.deepEqual(JSON.parse(readFileSync(file)), profile);
  assert.equal(run("offline", "cli.js", "logout", "--local").status, 0);
  assert.equal(existsSync(file), false);
  assert.equal(run("offline", "cli.js", "logout", "--local").status, 0);
  assert.equal(existsSync(requests), false);
});

test("normal logout keeps the pairing on transport errors and server failures", (t) => {
  const { run, file, profile } = fixture(t);
  for (const mode of ["offline", "502"]) {
    const result = run(mode, "cli.js", "logout");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /logout --local/);
    assert.deepEqual(JSON.parse(readFileSync(file)), profile);
  }
  for (const mode of ["204", "403"]) {
    writeFileSync(file, JSON.stringify(profile), { mode: 0o600 });
    assert.equal(run(mode, "cli.js", "logout").status, 0);
    assert.equal(existsSync(file), false);
  }
});

test("switching servers needs confirmation and a successful new login", (t) => {
  const { run, file, profile, requests } = fixture(t);
  const change = (answer, mode) =>
    run(
      mode,
      "--input-type=module",
      "-e",
      `import {login} from "./src/cli/login.js";
    await login({server:"https://new.example.org","no-open":true}, async () => "${answer}")`,
    );
  assert.equal(
    run("ok", "cli.js", "login", "new.example.org", "--no-open").status,
    1,
  );
  assert.equal(change("no", "ok").status, 1);
  assert.equal(existsSync(requests), false);
  assert.equal(change("yes", "denied").status, 1);
  assert.deepEqual(JSON.parse(readFileSync(file)), profile);
  const result = change("y", "ok");
  assert.equal(result.status, 0, result.stderr);
  const saved = JSON.parse(readFileSync(file));
  assert.equal(saved.server, "https://new.example.org");
  assert.equal(saved.login, "new");
  assert.notEqual(saved.key, profile.key);
  assert.doesNotMatch(readFileSync(requests, "utf8"), /old\.example/);
  if (process.platform !== "win32")
    assert.equal(statSync(file).mode & 0o077, 0);
});

test("removed foreground commands and options fail without touching pairing or starting apps", (t) => {
  const { run, file, requests, dir } = fixture(t);
  const saved = readFileSync(file, "utf8");
  for (const args of [
    ["control"],
    ["control", "--help"],
    ["control", "status"],
    ["control", "stop"],
    ["control", "codex"],
    ["control", "dsh", "vscode"],
    ["control", "opencode"],
    ["codex"],
    ["dsh"],
    ["vscode"],
    ["opencode"],
    ["all"],
    ["stop"],
    ["start"],
    ["start", "--apps", "dsh"],
    ["--apps", "codex"],
    ["--key-file", "fake", "--generate-key", "--device", "local"],
  ]) {
    const result = run("offline", "cli.js", ...args);
    assert.equal(result.status, 1, args.join(" "));
    assert.doesNotMatch(result.stdout, /kitedock control|Starting |Sharing /);
  }
  assert.equal(existsSync(requests), false);
  assert.equal(readFileSync(file, "utf8"), saved);
  assert.deepEqual(readdirSync(dir), ["device.json"]);
});

test("device commands manage pairing and reject invalid arguments", (t) => {
  const { run, file, requests } = fixture(t);
  const invoke = (...args) => run("offline", "cli.js", ...args);
  const status = invoke("device", "status");
  assert.match(status.stdout, /Saved pairing: Office/);
  assert.doesNotMatch(status.stdout, /Codex/);
  for (const args of [
    ["device", "stop"],
    ["control", "logout"],
    ["antigravity"],
    ["control", "antigravity"],
    ["control", "opencode", "antigravity"],
    ["start", "--apps", "antigravity"],
    ["control", "dsh", "bogus"],
    ["control", "codex", "--apps", "dsh"],
    ["update", "--local"],
    ["update", "codex"],
  ])
    assert.equal(invoke(...args).status, 1);
  assert.equal(existsSync(requests), false);
  assert.equal(invoke("device", "logout", "--local").status, 0);
  assert.equal(existsSync(file), false);
  const check = invoke("update", "--check");
  assert.equal(check.status, 1);
  assert.match(check.stderr, /npm/);
  assert.equal(
    readFileSync(requests, "utf8").trim(),
    "https://registry.npmjs.org/kitedock/latest",
  );
});

test("LAN relay help and invalid network options never touch an existing pairing", (t) => {
  const { run, file } = fixture(t);
  const saved = readFileSync(file, "utf8");
  const invoke = (...args) => run("offline", "cli.js", "relay", ...args);
  assert.match(invoke("--help").stdout, /relay pairing/);
  assert.match(invoke("--help").stdout, /relay lan/);
  for (const args of [
    ["unknown"],
    ["pairing", "0.0.0.0"],
    ["lan", "0.0.0.0"],
    ["lan", "example.org"],
    ["lan", "8.8.8.8"],
  ])
    assert.equal(invoke(...args).status, 1);
  assert.equal(readFileSync(file, "utf8"), saved);
});

test("main help directs paired users to the dashboard and omits removed commands", (t) => {
  const { run } = fixture(t);
  const help = run("offline", "cli.js", "--help");
  assert.equal(help.status, 0);
  assert.match(help.stdout, /My devices/);
  assert.doesNotMatch(
    help.stdout,
    /kitedock control|opencode|antigravity|--apps/i,
  );
});

test("paired interactive CLI gives the device dashboard without starting a foreground share", (t) => {
  const { run, requests, dir } = fixture(t);
  const result = run(
    "offline",
    "--input-type=module",
    "-e",
    `
    Object.defineProperty(process.stdin, "isTTY", {value:true});
    Object.defineProperty(process.stdout, "isTTY", {value:true});
    await import("./cli.js");
  `,
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /https:\/\/old\.example\.org\/devices\.html/);
  assert.match(result.stdout, /kitedock service start/);
  assert.doesNotMatch(result.stdout, /Select|Share |Retrying/);
  assert.equal(existsSync(requests), false);
  assert.deepEqual(readdirSync(dir), ["device.json"]);
});
