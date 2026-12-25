import test from "node:test";
import assert from "node:assert/strict";
import { catalog, route, devices } from "../src/desktop/devices.js";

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

test("VS Code casts only workbench windows and requires a specific window on both channels", async () => {
  const app = devices[0].apps.find((a) => a.id === "vscode");
  const prefix =
    "vscode-file://vscode-app/Applications/Visual%20Studio%20Code.app/Contents/Resources/app/out/vs/code/electron-browser/";
  const workbench = prefix + "workbench/workbench.html";
  assert.ok(app.page.test(workbench + "?v=1"));
  for (const url of [
    prefix + "sharedProcess/sharedProcess.html",
    workbench + ".bak",
    "vscode-webview://example/index.html",
    "https://example/?" + workbench,
  ])
    assert.equal(app.page.test(url), false);
  const id = "vscode-0123456789abcdef";
  const hosts = [
    {
      id: "mac",
      label: "Mac",
      apps: [
        {
          ...app,
          windows: async () => [{ id, label: "VS Code · demo", url: "secret" }],
        },
      ],
      resolve: async (app, id) => id,
    },
  ];
  const [host] = await catalog(hosts);
  assert.equal(host.apps[0].url, undefined);
  assert.equal(host.apps[0].id, id);
  for (const invalid of ["vscode", "vscode-123", "vscode-ABCD0123456789AB"])
    assert.equal(route("/mirror/mac/" + invalid + "/dom", hosts), undefined);
  for (const channel of app.channels)
    assert.equal(
      await route("/mirror/mac/" + id + "/" + channel, hosts).open(),
      id,
    );
});
