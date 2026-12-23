import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { service } from "../src/cli/service.js";
import { selection, manager } from "../src/cli/manager.js";
import { activate, appStatus } from "../src/desktop/launch.js";
import { actions, describe } from "../public/controls.js";

const app = { id: "codex", channels: ["dom", "frames"] };
const native = { id: "opencode", native: true, channels: ["frames"] };
const profile = {
  id: "A",
  server: "https://relay.example",
  provider: "microsoft",
  key: "private-token",
};
function temporary(t) {
  const home = mkdtempSync(join(tmpdir(), "kd-managed-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test("login service targets the user GUI session, writes no credentials, and uninstalls on stop", async (t) => {
  const home = temporary(t);
  const calls = [];
  let loaded = false;
  const agent = service({
    home,
    systemHome: home,
    uid: 501,
    platform: "darwin",
    node: "/Node & Co/bin/node",
    cli: "/test/cli.js",
    profile: () => profile,
    run: (file, [action, target]) => {
      assert.equal(file, "/bin/launchctl");
      calls.push(action);
      if (action === "print") {
        if (!loaded) throw Error();
        return "state = running";
      }
      if (action === "bootstrap") assert.equal(target, "gui/501");
      else assert.equal(target, "gui/501/org.kitedock.agent");
      loaded = action === "bootstrap";
    },
  });
  await agent.start();
  const file = join(home, "Library/LaunchAgents/org.kitedock.agent.plist");
  const xml = readFileSync(file, "utf8");
  assert.match(xml, /Node &amp; Co/);
  assert.match(xml, /SuccessfulExit<\/key><false/);
  assert.doesNotMatch(xml, /private-token|relay\.example|control|codex/);
  if (process.platform !== "win32")
    assert.equal(statSync(file).mode & 0o077, 0);
  assert.equal(agent.status(), "running");
  await agent.start();
  agent.stop();
  assert.equal(agent.status(), "not installed");
  assert.deepEqual(
    calls.filter((a) => a !== "print"),
    ["bootstrap", "bootout", "bootstrap", "bootout"],
  );
});

test("app probes distinguish debugging from a running process and do not probe unshared native windows", async () => {
  const lookup = async () => ({ pid: 3, path: "demo" });
  for (const [debug, state] of [
    [null, "debugOff"],
    [{ host: "x" }, "window"],
    [{ url: "x" }, "ready"],
  ])
    assert.equal(
      await appStatus(app, true, { lookup, probe: async () => debug }),
      state,
    );
  for (const [record, state] of [
    [{}, "missing"],
    [{ path: "demo" }, "stopped"],
    [{ multiple: true }, "multiple"],
  ])
    assert.equal(
      await appStatus(app, true, { lookup: async () => record }),
      state,
    );
  assert.equal(
    await appStatus(native, false, { lookup, resolve: () => assert.fail() }),
    "running",
  );
  assert.equal(
    await appStatus(native, true, {
      lookup,
      resolve: async () => {
        throw Error();
      },
    }),
    "permission",
  );
  const disabled = { ...app, state: "debugOff", enabled: true };
  assert.match(describe(disabled), /CDP.*重启.*保存/);
  assert.deepEqual(
    actions(disabled).map(([a]) => a),
    ["restart", "stop"],
  );
});

test("an ordinary start never quits even if a previously closed application has launched", async () => {
  const calls = [];
  const deps = {
    lookup: async () => ({ pid: 45, path: "demo" }),
    probe: async () => null,
    stop: async (_, pid) => calls.push(pid),
    open: async () => calls.push("opened"),
  };
  assert.equal(await activate(app, "start", deps), "changed");
  assert.deepEqual(calls, []);
  deps.probe = async () => ({ url: "ok" });
  assert.equal(await activate(app, "restart", deps), "ok");
  assert.deepEqual(calls, [45, "opened"]);
  deps.stop = async () => {
    throw Error("save dialog");
  };
  await assert.rejects(activate(app, "restart", deps), /save dialog/);
  assert.deepEqual(calls, [45, "opened"]);
});

test("sharing scopes survive restarts, isolate accounts, and reject unconfirmed or disconnected requests", async (t) => {
  const home = temporary(t),
    grants = selection(profile, home);
  const calls = [];
  const m = manager({
    grants,
    version: "0.17.0",
    inspect: async () => "ready",
    launch: async (a, action) => {
      calls.push([a.id, action]);
      return "ok";
    },
    update: async () => "current",
  });
  const run = (action, confirmed = false, target = app, active = () => true) =>
    m.run({ app: target.id, action, confirmed }, target, active);
  assert.equal((await m.status(app)).online, false);
  assert.equal(await run("restart"), "unavailable");
  assert.equal(await run("exec", true), "unavailable");
  assert.equal(await run("start", false, app, () => false), "unavailable");
  assert.deepEqual(calls, []);
  assert.equal(await run("start"), "ok");
  assert.equal(await run("start", false, native), "ok");
  assert.equal((await m.status(app)).online, true);
  assert.equal(selection(profile, home).has(app.id), true);
  assert.equal(selection({ ...profile, id: "B" }, home).has(app.id), false);
  assert.equal(await run("stop"), "ok");
  assert.equal((await m.status(app)).online, false);
  assert.equal((await m.status(native)).online, true);
  assert.equal(calls.length, 2);
  assert.equal(await run("update", false, { id: "service" }), "unavailable");
  assert.equal(await run("update", true, { id: "service" }), "current");
});

test("a transient launchd bootstrap failure during reload is retried without another bootout", async (t) => {
  const home = temporary(t);
  let attempts = 0,
    bootouts = 0;
  const reload = service({
    home,
    systemHome: home,
    platform: "darwin",
    uid: 501,
    profile: () => profile,
    run: (_, [action]) => {
      if (action === "bootout") bootouts++;
      if (action === "bootstrap" && ++attempts === 1)
        throw Object.assign(Error("busy"), { status: 5 });
      return "state = running";
    },
  });
  await reload.start();
  assert.equal(attempts, 2);
  assert.equal(bootouts, 1);
});
