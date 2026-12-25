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
import { activate, localStatus } from "../src/desktop/launch.js";

const codex = devices[0].apps.find((app) => app.id === "codex");
test("dashboard starts a stopped app or reopens a missing window without quitting", async () => {
  for (const pid of [undefined, 45]) {
    const calls = [];
    const result = await activate(codex, "start", {
      lookup: async () => ({ pid, path: "demo" }),
      probe: async () =>
        calls.length ? { url: "page" } : { host: "loopback" },
      stop: async () => assert.fail("unexpected quit"),
      open: async (path) => calls.push(path),
    });
    assert.equal(result, "ok");
    assert.deepEqual(calls, ["demo"]);
  }
});
test("dashboard refuses unavailable apps and an expired request before launching", async () => {
  for (const state of [{}, { multiple: true }, { path: "demo", pid: 12 }]) {
    assert.equal(
      await activate(codex, "restart", {
        lookup: async () => state,
        active: () => !state.pid,
        open: async () => assert.fail(),
        stop: async () => assert.fail(),
      }),
      "unavailable",
    );
  }
});
test("dashboard reports a failed launch if CDP never becomes ready", async () => {
  const result = await activate(codex, "start", {
    lookup: async () => ({ path: "demo" }),
    probe: async () => null,
    open: async () => {},
    timeout: 0,
  });
  assert.equal(result, "failed");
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
