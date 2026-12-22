import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { settings, random } from "../src/relay/auth.js";
import { pairing } from "../src/relay/pairing.js";
import { localPeer } from "../src/relay/lan.js";
import { relay } from "../relay.js";
import { origin, authorize } from "../src/cli/login.js";
import { loginCommand } from "../public/setup.js";

const password = random();
const site = "http://192.168.1.60:8080";
const env = {
  PUBLIC_ORIGIN: site,
  KITEDOCK_AUTH: "lan",
  KITEDOCK_LAN_PASSWORD: password,
  KITEDOCK_DB: ":memory:",
};

test("LAN is explicit and accepts only canonical private or loopback addresses", () => {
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
    { KITEDOCK_LAN_PASSWORD: "short" },
    { KITEDOCK_LAN_PASSWORD: "" },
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
  assert.match(await page.text(), /局域网登录/);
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
    (await request("/auth/lan", { password }, "", "https://other.example"))
      .status,
    403,
  );
  for (let n = 0; n < 10; n++) {
    const res = await request("/auth/lan", { password: "incorrect" });
    assert.equal(res.status, 403);
    assert.equal(res.headers.has("set-cookie"), false);
  }
  assert.equal((await request("/auth/lan", { password })).status, 429);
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
    assert.equal(device.provider, "lan");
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
    assert.match(await signed.text(), /data-auth="lan"/);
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
    assert.equal(catalog.headers.get("X-Mirror-Auth"), "lan");
    assert.equal((await catalog.json())[0].id, device.id);
    const viewer = dial(view, { Cookie: cookie, Origin: site });
    await once(viewer, "open");
    const closed = once(viewer, "close");
    assert.equal((await request("/auth/logout", {}, cookie)).status, 204);
    assert.equal((await closed)[0], 4003);
    assert.equal((await request("/api/devices", null, cookie)).status, 401);
    const session = async (request, password) =>
      (await request("/auth/lan", { password })).headers
        .get("set-cookie")
        .split(";")[0];
    const old = await session(request, password);
    agent.terminate();
    server.close();
    await once(server, "close");
    const replacement = random();
    const second = await fixture(t, {
      ...options,
      KITEDOCK_LAN_PASSWORD: replacement,
    });
    assert.equal((await second.request("/api/me", null, old)).status, 401);
    assert.equal((await second.request("/auth/lan", { password })).status, 403);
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
  const res = await request("/auth/lan", { password });
  assert.match(res.headers.get("set-cookie"), /^__Host-kd_lan=.*; Secure;/);
});
