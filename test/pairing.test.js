import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { settings, random } from "../src/relay/auth.js";
import { pairing } from "../src/relay/pairing.js";
import { localPeer } from "../src/relay/access.js";
import { relay } from "../relay.js";
import { origin, authorize } from "../src/cli/login.js";
import { loginCommand } from "../public/setup.js";

const password = random();
const site = "http://192.168.1.60:8080";
const env = {
  PUBLIC_ORIGIN: site,
  KITEDOCK_AUTH: "pairing",
  KITEDOCK_ACCESS_PASSWORD: password,
  KITEDOCK_DB: ":memory:",
};

test("Pairing is explicit and HTTP requires canonical private or loopback addresses", () => {
  for (const url of [
    site,
    "http://10.0.0.8",
    "http://172.16.0.1",
    "http://172.31.255.254:8080",
    "http://127.0.0.1:8000",
  ]) {
    assert.equal(settings({ ...env, PUBLIC_ORIGIN: url }).origin, url);
    assert.equal(origin(url, true), url);
    assert.throws(() => origin(url));
    assert.equal(loginCommand(url, true), "kitedock device login " + url);
  }
  for (const url of [
    "http://localhost",
    "http://0.0.0.0",
    "http://172.32.0.1",
    "http://1.1.1.1",
    "http://192.168.1.60.example.org",
    "http://10.0.1",
    "http://10.1.2.256",
    "http://10.1.1.1:0",
    site + "/url",
    site + "?other",
    "http://user@192.168.1.1",
  ]) {
    assert.throws(() => settings({ ...env, PUBLIC_ORIGIN: url }));
    assert.throws(() => origin(url, true));
    assert.equal(loginCommand(url, true), null);
  }
  for (const patch of [
    { KITEDOCK_AUTH: undefined },
    { KITEDOCK_AUTH: "unknown" },
    { KITEDOCK_ACCESS_PASSWORD: "short" },
    { KITEDOCK_ACCESS_PASSWORD: "" },
    { KITEDOCK_DB: "" },
    { DEVICE_KEYS: "key" },
    { MICROSOFT_CLIENT_ID: "wrong" },
  ])
    assert.throws(() => settings({ ...env, ...patch }));
  assert.equal(localPeer("::ffff:10.1.1.2"), true);
  assert.equal(localPeer("::ffff:8.8.8.8"), false);
  assert.equal(localPeer("2001:db8::1"), false);
});

test("LAN pairing requires a live approval and consumes the handle exactly once", async (t) => {
  let now = 0;
  const pairs = pairing(settings(env), { now: () => now });
  t.after(() => pairs.close());
  const start = async () => (await pairs.begin("127.0.0.1", "Demo"))[1];
  const first = await start();
  assert.match(first.code, /^\d{8}$/);
  assert.equal((await pairs.poll(first.handle))[0], 202);
  assert.equal(pairs.approve("bad"), false);
  now += 300000;
  assert.equal(pairs.approve(first.code), false);
  assert.equal((await pairs.poll(first.handle))[0], 410);
  const next = await start();
  assert.equal(pairs.approve(next.code), true);
  assert.equal(pairs.approve(next.code), false);
  const result = await pairs.poll(next.handle);
  assert.equal(result[0], 200);
  assert.equal((await pairs.poll(next.handle))[0], 410);
  const other = await start();
  assert.equal(pairs.approve(other.code), true);
  assert.equal((await pairs.poll(other.handle))[1].error, "label_taken");
});

async function fixture(t, overrides = {}) {
  const server = relay(
    { ...env, ...overrides },
    () => assert.fail("unexpected OAuth"),
    { now: Date.now },
  );
  // The process listens on an ephemeral loopback port. Model the configured
  // Host without binding any interface on the user's network.
  const url = new URL(overrides.PUBLIC_ORIGIN || site);
  const adjust = (req) => {
    if (req.headers.host === host) req.headers.host = url.host;
  };
  server.prependListener("request", adjust);
  server.prependListener("upgrade", adjust);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const host = "127.0.0.1:" + server.address().port;
  const base = "http://" + host;
  const sockets = [];
  t.after(() => {
    for (const ws of sockets) ws.terminate();
    if (server.listening) server.close();
  });
  const request = (path, form, cookie = "", source = url.origin) =>
    fetch(base + path, {
      method: form ? "POST" : "GET",
      redirect: "manual",
      headers: { Cookie: cookie, Origin: source },
      body: form ? new URLSearchParams(form) : undefined,
    });
  const dial = (path, headers) => {
    const ws = new WebSocket("ws://" + host + path, { headers });
    sockets.push(ws);
    return ws;
  };
  return { base, request, dial, server };
}

test("LAN protects HTML, APIs and pairing, rate limits attempts and has no OAuth entry", async (t) => {
  const { request } = await fixture(t);
  const page = await request("/");
  const html = await page.text();
  assert.match(html, /配对码模式/);
  assert.match(html, /rel="manifest" href="\/manifest.webmanifest"/);
  assert.match(html, /src="\/install.js"/);
  assert.match(
    page.headers.get("content-security-policy"),
    /manifest-src 'self'/,
  );
  assert.equal((await request("/manifest.webmanifest")).status, 200);
  assert.equal(page.headers.has("strict-transport-security"), false);
  for (const path of ["/api/devices", "/api/me", "/app.js", "/index.html"])
    assert.equal((await request(path)).status, 401);
  for (const path of [
    "/auth/login",
    "/auth/callback",
    "/auth/invite",
    "/invite",
  ])
    assert.ok((await request(path)).status >= 400);
  assert.equal(
    (await request("/auth/password", { password }, "", "https://other.example"))
      .status,
    403,
  );
  for (let n = 0; n < 10; n++) {
    const res = await request("/auth/password", { password: "incorrect" });
    assert.equal(res.status, 403);
    assert.equal(res.headers.has("set-cookie"), false);
  }
  assert.equal((await request("/auth/password", { password })).status, 429);
});

test(
  "LAN CLI, password approval, authorized streams, logout and persistent device revocation",
  { timeout: 10000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "kitedock-lan-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const options = { KITEDOCK_DB: join(dir, "devices.sqlite") };
    const { base, request, dial, server } = await fixture(t, options);
    let approval, cookie;
    const device = await authorize(
      base,
      "Demo Mac",
      (code, link) => {
        assert.equal(link, base + "/pair");
        approval = code;
      },
      async () => {
        assert.equal((await request("/pair", { code: approval })).status, 403);
        assert.equal(
          (
            await request(
              "/pair",
              { password, code: approval },
              "",
              "https://other.example",
            )
          ).status,
          403,
        );
        const res = await request("/pair", { password, code: approval });
        assert.equal(res.status, 200);
        assert.match(await res.text(), /已确认配对/);
        const set = res.headers.get("set-cookie");
        assert.match(set, /HttpOnly; SameSite=Strict/);
        assert.doesNotMatch(set, /Secure|__Host-/);
        cookie = set.split(";")[0];
      },
    );
    assert.equal(device.provider, "pairing");
    assert.equal(device.label, "Demo Mac");
    assert.equal(
      (await request("/pair", { code: approval }, cookie)).status,
      400,
    );
    const signed = await request("/", null, cookie);
    assert.match(
      signed.headers.get("content-security-policy"),
      /ws:\/\/192\.168\.1\.60:8080/,
    );
    assert.match(await signed.text(), /data-auth="pairing"/);
    assert.equal((await request("/auth/renew", {}, cookie)).status, 204);
    const agent = dial("/agent", {
      "X-Mirror-Device": device.id,
      Authorization: "Bearer " + device.key,
    });
    await once(agent, "open");
    agent.send('[{"id":"codex","online":true}]');
    const view = "/mirror/" + device.id + "/codex/dom";
    for (const headers of [
      { Origin: site },
      { Cookie: cookie, Origin: "http://other.example" },
    ]) {
      const ws = dial(view, headers);
      const [error] = await once(ws, "error");
      assert.match(error.message, /403/);
    }
    const catalog = await request("/api/devices", null, cookie);
    assert.equal(catalog.headers.get("X-Mirror-Auth"), "pairing");
    assert.equal((await catalog.json())[0].id, device.id);
    const viewer = dial(view, { Cookie: cookie, Origin: site });
    await once(viewer, "open");
    const closed = once(viewer, "close");
    assert.equal((await request("/auth/logout", {}, cookie)).status, 204);
    assert.equal((await closed)[0], 4003);
    assert.equal((await request("/api/devices", null, cookie)).status, 401);
    const session = async (request, password) =>
      (await request("/auth/password", { password })).headers
        .get("set-cookie")
        .split(";")[0];
    const old = await session(request, password);
    agent.terminate();
    server.close();
    await once(server, "close");
    const replacement = random();
    const second = await fixture(t, {
      ...options,
      KITEDOCK_ACCESS_PASSWORD: replacement,
    });
    assert.equal((await second.request("/api/me", null, old)).status, 401);
    assert.equal(
      (await second.request("/auth/password", { password })).status,
      403,
    );
    const fresh = await session(second.request, replacement);
    const list = async () =>
      (await (await second.request("/api/paired", null, fresh)).json()).devices;
    assert.equal((await list())[0].id, device.id);
    assert.equal(
      (await second.request("/api/revoke/" + device.id, {}, fresh)).status,
      200,
    );
    assert.deepEqual(await list(), []);
  },
);

test("LAN behind private HTTPS keeps Secure cookies", async (t) => {
  const { request } = await fixture(t, { PUBLIC_ORIGIN: "https://10.0.0.2" });
  const res = await request("/auth/password", { password });
  assert.match(res.headers.get("set-cookie"), /^__Host-kd_pairing=.*; Secure;/);
});

test("pairing is independent of the network and CLI approval stays on the configured HTTPS origin", async (t) => {
  const site = "https://pair.example.org:9443";
  const config = settings({ ...env, PUBLIC_ORIGIN: site });
  assert.equal(config.privateOnly, false);
  assert.equal(loginCommand(site, true), "kitedock device login " + site);
  assert.throws(() =>
    settings({ ...env, KITEDOCK_AUTH: "lan", PUBLIC_ORIGIN: site }),
  );
  const { request } = await fixture(t, { PUBLIC_ORIGIN: site });
  const signed = await request("/auth/password", { password });
  const cookie = signed.headers.get("set-cookie").split(";")[0];
  const home = await request("/", null, cookie);
  assert.match(
    home.headers.get("content-security-policy"),
    /wss:\/\/pair\.example\.org:9443/,
  );
  assert.equal((await request("/auth/login")).status, 403);
  const handle = random();
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === site + "/api/cli/begin")
      return Response.json({
        provider: "pairing",
        code: "00334455",
        handle,
        expires: 300,
        verification_uri: "https://other.example",
      });
    assert.equal(url, site + "/api/cli/poll");
    return Response.json({
      id: "kd_" + "c".repeat(32),
      key: random(),
      login: "lan",
      label: "Desktop",
    });
  });
  const d = await authorize(
    site,
    "Desktop",
    (code, link) => {
      assert.equal(link, site + "/pair");
      assert.equal(code, "00334455");
    },
    async () => {},
  );
  assert.equal(d.provider, "pairing");
});

test(
  "pairing dashboard manages two apps independently and cannot open a stopped stream",
  { timeout: 7000 },
  async (t) => {
    const { start } = await import("../src/cli/client.js");
    const { manager, selection } = await import("../src/cli/manager.js");
    const { devices } = await import("../src/desktop/devices.js");
    const { base, request, dial } = await fixture(t);
    const directory = mkdtempSync(join(tmpdir(), "kd-controls-"));
    t.after(() => rmSync(directory, { force: true, recursive: true }));
    let approval, cookie;
    const d = await authorize(
      base,
      "demo",
      (code) => (approval = code),
      async () => {
        const result = await request("/pair", { password, code: approval });
        cookie = result.headers.get("set-cookie").split(";")[0];
      },
    );
    const states = { codex: "debugOff", dsh: "stopped" };
    const m = manager({
      version: "0.17.0",
      grants: selection(d, directory),
      inspect: async (a) => states[a.id] || "missing",
      launch: async (a, action) => {
        if (states[a.id] === "debugOff" && action !== "restart")
          return "changed";
        states[a.id] = "ready";
        return "ok";
      },
    });
    let ready;
    const connected = new Promise((r) => (ready = r));
    const disconnect = start({
      ...d,
      url: base.replace("http", "ws"),
      apps: devices[0].apps,
      manager: m,
      log: () => ready(),
      resolve: async () => {
        throw Error("no real apps");
      },
    });
    t.after(disconnect);
    await connected;
    const rows = async () =>
      (await (await request("/api/paired", null, cookie)).json()).devices[0]
        .apps;
    for (let i = 0; i < 60 && !(await rows()); i++)
      await new Promise((r) => setTimeout(r, 10));
    const act = async (app, action) =>
      (
        await (
          await fetch(base + "/api/manage/" + d.id + "/" + app + "/" + action, {
            method: "POST",
            headers: { cookie, origin: site, "X-KiteDock-Confirm": action },
          })
        ).json()
      ).result;
    assert.equal(await act("codex", "start"), "changed");
    assert.equal(await act("codex", "restart"), "ok");
    assert.equal(await act("dsh", "start"), "ok");
    assert.equal((await rows()).filter((a) => a.online).length, 2);
    assert.equal(await act("codex", "stop"), "ok");
    assert.deepEqual(
      (await rows()).filter((a) => a.online).map((a) => a.id),
      ["dsh"],
    );
    const ws = dial("/mirror/" + d.id + "/codex/dom", {
      Origin: site,
      Cookie: cookie,
    });
    assert.match((await once(ws, "error"))[0].message, /403/);
  },
);
