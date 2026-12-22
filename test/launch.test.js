import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { debuggerStatus, target } from "../src/desktop/bridge.js";
import { devices } from "../src/desktop/devices.js";
import { localStatus, prepareApp } from "../src/desktop/launch.js";

const codex = devices[0].apps.find((app) => app.id === "codex");
const ready = {
  host: "127.0.0.1:52525",
  url: "ws://127.0.0.1:52525/devtools/page/AB",
};
const path = "/Applications/ChatGPT.app";

function fixture(probes, state = { path, pid: 42 }) {
  const calls = [];
  return {
    calls,
    options: {
      log() {},
      probe: async () => probes.shift(),
      lookup: async () => state,
      stop: async (app, pid) => calls.push(["quit", app.id, pid]),
      open: async (file) => calls.push(["open", file]),
    },
  };
}

test("reuse an active debugger, including one that comes up during inspection", async () => {
  for (const probes of [[ready], [null, ready]]) {
    const { calls, options } = fixture(probes);
    assert.equal(await prepareApp(codex, options), ready.host);
    assert.deepEqual(calls, []);
  }
});

test("start a stopped app and wait for a matching window", async () => {
  const { calls, options } = fixture([null, { host: ready.host }, ready], {
    path,
  });
  assert.equal(await prepareApp(codex, options), ready.host);
  assert.deepEqual(calls, [["open", path]]);
});

test("reopen a missing window without quitting a running debugger", async () => {
  const { calls, options } = fixture([{ host: ready.host }, ready]);
  assert.equal(await prepareApp(codex, options), ready.host);
  assert.deepEqual(calls, [["open", path]]);
});

test("restart only the selected app when debugging is off", async () => {
  const { calls, options } = fixture([null, null, ready]);
  assert.equal(await prepareApp(codex, options), ready.host);
  assert.deepEqual(calls, [
    ["quit", "codex", 42],
    ["open", path],
  ]);
});

test("never relaunch after a cancelled quit or retry a failed launch in a loop", async () => {
  const { calls, options } = fixture([]);
  options.stop = async () => {
    throw Error("Save prompt");
  };
  await assert.rejects(prepareApp(codex, options), /quit normally/);
  assert.deepEqual(calls, []);
  const stopped = fixture([], { path });
  stopped.options.timeout = 0;
  await assert.rejects(prepareApp(codex, stopped.options), /kitedock status/);
  assert.deepEqual(stopped.calls, [["open", path]]);
});

test("status verifies the live browser identity and reports a port even before pairing", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "kitedock-test-"));
  const previous = process.env.HOME;
  process.env.HOME = home;
  t.after(async () => {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
    await rm(home, { recursive: true, force: true });
  });
  const dir = join(home, "Library/Application Support/Codex");
  await mkdir(dir, { recursive: true });
  const file = join(dir, "DevToolsActivePort");
  const pages = [{ type: "page", url: "https://example.org", id: "ABC" }];
  const server = createServer((req, res) => {
    const body =
      req.url === "/json/version"
        ? { webSocketDebuggerUrl: "ws://" + host + "/devtools/browser/id" }
        : pages;
    res.end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const host = "127.0.0.1:" + port;
  await writeFile(file, port + "\n/devtools/browser/old");
  assert.equal(await debuggerStatus(codex), undefined);
  await assert.rejects(target(codex));
  await writeFile(file, port + "\n/devtools/browser/id");
  assert.deepEqual(await debuggerStatus(codex), { host });
  assert.match(await localStatus(codex), /main window unavailable/);
  await assert.rejects(target(codex));
  pages.push({ type: "page", url: "app://-/index.html", id: "ABC" });
  assert.equal(await target(codex), "ws://" + host + "/devtools/page/ABC");
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["cli.js", "status"],
    {
      env: { ...process.env, USERPROFILE: home },
    },
  );
  assert.match(stdout, /Not paired/);
  assert.ok(stdout.includes("Codex ready (debugger " + host + ")"));
  assert.ok(!stdout.includes("/devtools/"));
});
