import test from "node:test";
import assert from "node:assert/strict";
import { catalog, route } from "../src/desktop/devices.js";

const machines = ["laptop", "studio"].map((id) => ({
  id,
  label: id,
  apps: [{ id: "dsh", label: "DeepSeek Harness" }],
  resolve: async (app) => id + "/" + app.id,
}));
machines[1].apps.push({ id: "codex", label: "Codex" });
test("the same app on two hosts has independent routes and control sessions", async () => {
  const a = route("/mirror/laptop/dsh/dom", machines);
  const b = route("/mirror/studio/dsh/dom", machines);
  assert.notEqual(a.key, b.key);
  assert.equal(await a.open(), "laptop/dsh");
  assert.equal(await b.open(), "studio/dsh");
  assert.equal(b.key, route("/mirror/studio/dsh/frames", machines).key);
  assert.equal(
    await route("/mirror/studio/codex/frames", machines).open(),
    "studio/codex",
  );
  const devices = await catalog(machines);
  assert.deepEqual(
    devices.map((d) => d.apps.length),
    [1, 2],
  );
  assert.equal(JSON.stringify(devices).includes("resolve"), false);
});
test("reject missing devices, unregistered apps and arbitrary CDP URLs", () => {
  for (const path of [
    "/mirror/other/dsh/dom",
    "/mirror/laptop/codex/dom",
    "/mirror/laptop/dsh/raw",
    "/mirror/studio/dsh/dom?url=external",
    "/mirror/local/../dom",
  ])
    assert.equal(route(path, machines), undefined);
});
