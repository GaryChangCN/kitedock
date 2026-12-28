import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { WebSocket, WebSocketServer } from "ws";
import { relay } from "../relay.js";
import { start } from "../src/cli/client.js";
import { headerSize, imageCache, maxBytes } from "../public/images.js";
import { invitations } from "../invite.js";
import { PERSONAL_TENANT } from "../src/relay/microsoft.js";
import { encodePatch } from "../src/desktop/dom-stream.js";
import { domDecoder } from "../public/images.js";
import { random, digest } from "../src/relay/auth.js";

const readyManager = {
  version: "1.0.0",
  enabled: () => true,
  status: async ({ id }) => ({
    id,
    state: "ready",
    online: true,
    enabled: true,
    version: "1.0.0",
  }),
};
const key = random(),
  origin = "https://mirror.example.org";
const alice = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  bob = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",
  otherId = "cccccccc-cccc-4ccc-cccc-cccccccccccc",
  clientId = "dddddddd-dddd-4ddd-dddd-dddddddddddd";
const env = {
  PUBLIC_ORIGIN: origin,
  MICROSOFT_ALLOWED_IDS: alice,
  MICROSOFT_CLIENT_SECRET: random(),
  MICROSOFT_CLIENT_ID: clientId,
  DEVICE_KEYS: "pc:" + digest(key),
};
test("relay refuses insecure or incomplete configuration", () => {
  for (const patch of [
    { PUBLIC_ORIGIN: "http://mirror.example.org" },
    { MICROSOFT_ALLOWED_IDS: "" },
    { MICROSOFT_ALLOWED_IDS: "*" },
    { DEVICE_KEYS: "" },
    { MICROSOFT_CLIENT_SECRET: "" },
    { DEVICE_KEYS: "pc:" + digest(key) + ",box:" + digest(key) },
  ])
    assert.throws(() => relay({ ...env, ...patch }));
});

async function fixture(t, overrides = {}, provider) {
  const challenges = new Set();
  const server = relay(
    { ...env, ...overrides },
    async (cfg, code, verifier) => {
      assert.ok(challenges.has(digest(verifier)));
      if (code === "invitee")
        return { id: otherId, email: "Guest@example.org" };
      if (code === "allowed")
        return {
          id: alice,
          login: "Alice",
          name: "林青",
          username: "alice@example.org",
        };
      if (code === "second") return { id: bob, login: "BoB" };
      return {
        id: otherId,
        login: "mallory",
        name: "alice",
        email: "alice@example.org",
      };
    },
    provider,
  );
  server.prependListener("request", (req) => {
    if (req.headers.host === host) req.headers.host = "mirror.example.org";
  });
  // Simulate the tunnel forwarding the public Host for the loopback CLI.
  server.prependListener("upgrade", (req) => {
    if (req.headers.host === host) req.headers.host = "mirror.example.org";
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const host = "127.0.0.1:" + server.address().port;
  const pool = [];
  function close() {
    if (!server.listening) return;
    for (const ws of pool) ws.terminate();
    server.closeAllConnections();
    const closed = once(server, "close");
    server.close();
    return closed;
  }
  // Some tests register an agent's cleanup after this hook. Do not wait for
  // upgraded sockets here, only when explicitly restarting the relay.
  t.after(() => {
    close();
  });
  function request(path, cookie = "", method = "GET", source = origin, body) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        "http://" + host + path,
        {
          method,
          headers: {
            Host: "mirror.example.org",
            Cookie: cookie,
            Origin: source,
            ...(body
              ? { "Content-Type": "application/x-www-form-urlencoded" }
              : {}),
          },
        },
        (res) => {
          let text = "";
          res.on("data", (buf) => (text += buf));
          res.on("end", () =>
            resolve({ status: res.statusCode, text, headers: res.headers }),
          );
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  }
  async function begin(body) {
    const { headers, status } = body
      ? await request("/auth/invite", "", "POST", origin, body)
      : await request("/auth/login");
    assert.equal(status, 303);
    const url = new URL(headers.location);
    assert.equal(url.origin, "https://login.microsoftonline.com");
    assert.equal(url.pathname, "/consumers/oauth2/v2.0/authorize");
    assert.equal(
      url.searchParams.get("scope"),
      body ? "openid profile email" : "openid profile",
    );
    assert.equal(url.searchParams.get("response_type"), "code");
    assert.equal(url.searchParams.get("prompt"), "select_account");
    assert.equal(url.searchParams.get("client_id"), clientId);
    assert.ok(url.searchParams.get("nonce")?.length >= 32);
    challenges.add(url.searchParams.get("code_challenge"));
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    return {
      path: "/auth/callback?state=" + url.searchParams.get("state") + "&code=",
      cookie: headers["set-cookie"][0].split(";")[0],
    };
  }
  async function login(code = "allowed") {
    const { path, cookie } = await begin();
    const answer = await request(path + code, cookie);
    assert.equal(answer.status, 303);
    const set = answer.headers["set-cookie"][1];
    assert.match(set, /Secure; HttpOnly; SameSite=Lax/);
    assert.match(set, /Max-Age=2592000$/);
    return set.split(";")[0];
  }
  const dial = (path, headers = {}, protocols = []) => {
    const ws = new WebSocket("ws://" + host + path, protocols, {
      headers: { host: "mirror.example.org", ...headers },
    });
    pool.push(ws);
    return ws;
  };
  return { request, begin, login, dial, host, close };
}

test("the install manifest and icons work without cookies and always launch the console", async (t) => {
  const { request, login, host } = await fixture(t);
  const signedIn = await login();
  for (const cookie of ["", signedIn]) {
    const page = await request("/", cookie);
    assert.match(
      page.headers["content-security-policy"],
      /manifest-src 'self'/,
    );
    assert.match(page.headers["cache-control"], /no-store/);
    assert.match(page.text, /rel="manifest" href="\/manifest.webmanifest"/);
    assert.match(
      page.text,
      /rel="apple-touch-icon" href="\/apple-touch-icon.png"/,
    );
    assert.match(page.text, /src="\/install.js"/);
    assert.match(page.text, /id="install"/);
  }
  assert.equal((await request("/install.js")).status, 200);
  const response = await request("/manifest.webmanifest");
  assert.match(
    response.headers["content-type"],
    /^application\/manifest\+json/,
  );
  assert.match(response.headers["cache-control"], /no-store/);
  const manifest = JSON.parse(response.text);
  assert.equal(manifest.name, "KiteDock");
  assert.equal(manifest.display, "standalone");
  for (const key of ["id", "start_url", "scope"])
    assert.equal(manifest[key], "/");
  assert.deepEqual(
    manifest.icons.map(({ sizes, purpose = "any" }) => [sizes, purpose]),
    [
      ["192x192", "any"],
      ["512x512", "any"],
      ["512x512", "maskable"],
    ],
  );
  for (const icon of [
    ...manifest.icons,
    { src: "/apple-touch-icon.png", sizes: "180x180" },
  ]) {
    assert.match(icon.src, /^\/[\w-]+\.png$/);
    const res = await fetch("http://" + host + icon.src);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /^image\/png/);
    const data = Buffer.from(await res.arrayBuffer());
    assert.equal(data.toString("hex", 0, 8), "89504e470d0a1a0a");
    assert.equal(
      data.readUInt32BE(16) + "x" + data.readUInt32BE(20),
      icon.sizes,
    );
  }
  assert.equal((await request("/frame.html")).status, 401);
  const frame = await request("/frame.html", signedIn);
  assert.doesNotMatch(frame.headers["content-security-policy"], /manifest-src/);
  assert.doesNotMatch(frame.text, /manifest|install\.js/);
});

test("browser sessions survive restarts, renew on activity and expire after 30 idle days", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kite-session-"));
  const opts = { KITEDOCK_DB: join(dir, "sessions.sqlite") };
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const day = 86400000;
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const first = await fixture(t, opts);
  const idle = await first.login();
  const active = await first.login();
  const entering = await first.login();
  await first.close();
  const db = new DatabaseSync(opts.KITEDOCK_DB);
  const rows = db.prepare("SELECT * FROM web_sessions").all();
  db.close();
  const secret = active.split("=")[1];
  assert.ok(rows.some((row) => row.key === digest(secret)));
  assert.ok(!JSON.stringify(rows).includes(secret));
  const changed = await fixture(t, { ...opts, MICROSOFT_CLIENT_ID: otherId });
  assert.equal((await changed.request("/api/me", active)).status, 401);
  await changed.close();
  now += 29 * day;
  const second = await fixture(t, opts);
  const { request } = second;
  assert.deepEqual(JSON.parse((await request("/api/me", active)).text), {
    name: "林青",
    username: "alice@example.org",
  });
  const poll = await request("/api/devices?offline=1", idle);
  assert.equal(poll.status, 200);
  assert.equal(poll.headers["set-cookie"], undefined);
  const foreign = await request(
    "/auth/renew",
    idle,
    "POST",
    "https://other.example",
  );
  assert.equal(foreign.status, 403);
  const renewed = await request("/auth/renew", active, "POST");
  assert.equal(renewed.status, 204);
  assert.ok(renewed.headers["set-cookie"][0].startsWith(active + ";"));
  assert.match(
    renewed.headers["set-cookie"][0],
    /Secure; HttpOnly; SameSite=Lax; Path=\/; Max-Age=2592000$/,
  );
  const repeat = await request("/auth/renew", active, "POST");
  assert.equal(repeat.headers["set-cookie"], undefined);
  assert.match(
    (await request("/", entering)).headers["set-cookie"][0],
    /Max-Age=2592000$/,
  );
  await second.close();
  now += day;
  const third = await fixture(t, opts);
  assert.equal((await third.request("/auth/renew", idle, "POST")).status, 401);
  assert.equal((await third.request("/api/me", active)).status, 200);
  assert.equal((await third.request("/api/me", entering)).status, 200);
  assert.equal(
    (await third.request("/auth/logout", entering, "POST")).status,
    204,
  );
  await third.close();
  const last = await fixture(t, opts);
  assert.equal((await last.request("/api/me", entering)).status, 401);
  now += 29 * day;
  assert.equal((await last.request("/auth/renew", active, "POST")).status, 401);
  assert.equal((await last.request("/api/me", active)).status, 401);
  await last.close();
});
test(
  "an open mirror follows the renewed deadline and closes on idle expiry",
  { timeout: 5000 },
  async (t) => {
    const day = 86400000;
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    t.mock.timers.enable({ apis: ["setInterval"] });
    const { dial, login, request } = await fixture(t);
    const cookie = await login();
    const agent = dial("/agent", {
      Authorization: "Bearer " + key,
      "X-Mirror-Device": "pc",
    });
    await once(agent, "open");
    agent.send('[{"id":"codex","online":true}]');
    for (
      let i = 0;
      i < 30 && (await request("/api/devices", cookie)).text === "[]";
      i++
    )
      await wait(10);
    const viewer = dial("/mirror/pc/codex/dom", {
      Cookie: cookie,
      Origin: origin,
    });
    await once(viewer, "open");
    now += 29 * day;
    assert.equal((await request("/auth/renew", cookie, "POST")).status, 204);
    now += day;
    const ping = Promise.all([once(viewer, "ping"), once(agent, "ping")]);
    t.mock.timers.tick(20000);
    await ping;
    await Promise.all(
      [viewer, agent].map(async (ws) => {
        ws.ping();
        await once(ws, "pong");
      }),
    );
    assert.equal(viewer.readyState, WebSocket.OPEN);
    now += 29 * day;
    const ended = once(viewer, "close");
    t.mock.timers.tick(20000);
    assert.equal((await ended)[0], 4003);
  },
);
test("OAuth cookie binding, one-time state, allowlist and logout", async (t) => {
  const { request, begin, login } = await fixture(t);
  assert.equal((await request("/api/devices")).status, 401);
  assert.match((await request("/")).text, /auth\/login/);
  assert.equal((await request("/api/me")).status, 401);
  assert.equal((await request("/app.js")).status, 401);
  assert.equal((await request("/setup.js")).status, 401);
  assert.match(
    (await request("/favicon.svg")).headers["content-type"],
    /^image\/svg\+xml/,
  );
  assert.equal((await request("/theme.js")).status, 200);
  assert.equal(
    (await request("/favicon.ico")).headers.location,
    "/favicon.svg",
  );
  const browser = await login();
  for (const file of ["codex.png", "dsh.svg"]) {
    const path = "/" + file;
    assert.equal((await request(path)).status, 401);
    const logo = await request(path, browser);
    assert.equal(logo.status, 200);
    assert.match(
      logo.headers["content-type"],
      file.endsWith(".png") ? /^image\/png/ : /^image\/svg\+xml/,
    );
  }
  const setup = await request("/setup.js", browser);
  assert.equal(setup.status, 200);
  assert.match(setup.headers["content-type"], /^text\/javascript/);
  for (const path of ["/", "/devices.html", "/login.html"]) {
    const page = await request(path, browser);
    assert.match(page.text, /rel="icon"[^>]+favicon.svg/);
    assert.ok(page.text.includes('src="/theme.js"'));
  }
  const { path, cookie } = await begin();
  assert.equal((await request(path + "allowed")).status, 403);
  assert.equal((await request(path + "denied", cookie)).status, 403);
  assert.equal((await request(path + "allowed", cookie)).status, 403);
  const token = await login();
  assert.equal(
    (await request("/auth/logout", token, "POST", "https://attacker.example"))
      .status,
    403,
  );
  assert.equal((await request("/api/devices", token)).text, "[]");
  const me = await request("/api/me", token);
  assert.deepEqual(JSON.parse(me.text), {
    name: "林青",
    username: "alice@example.org",
  });
  assert.match(me.headers["cache-control"], /no-store/);
  assert.equal((await request("/auth/logout", token, "POST")).status, 204);
  assert.equal((await request("/api/me", token)).status, 401);
  assert.equal((await request("/api/devices", token)).status, 401);
});
test(
  "authenticated relay binds app, browser and one-time stream ticket",
  { timeout: 6000 },
  async (t) => {
    const { request, login, dial } = await fixture(t);
    const cookie = await login(),
      headers = { Origin: origin, Cookie: cookie };
    const device = { Authorization: "Bearer " + key, "X-Mirror-Device": "pc" };
    const agent = dial("/agent", device);
    await once(agent, "open");
    agent.send(JSON.stringify([{ id: "codex", online: true }]));
    for (
      let i = 0;
      i < 30 && (await request("/api/devices", cookie)).text === "[]";
      i++
    )
      await wait(10);
    assert.equal(
      JSON.parse((await request("/api/devices", cookie)).text)[0].id,
      "pc",
    );
    const path = "/mirror/pc/codex/dom";
    async function rejects(path, headers) {
      const [error] = await once(dial(path, headers), "error");
      assert.match(error.message, /403/);
    }
    await rejects(path, { Origin: origin });
    await rejects(path, { ...headers, Origin: "https://attacker.example" });
    await rejects("/mirror/pc/dsh/dom", headers);
    await rejects("/mirror/pc/codex/raw", headers);
    await rejects("/agent", { ...device, Authorization: "Bearer " + random() });
    await rejects("/stream", device);
    const pending = once(agent, "message");
    const viewer = dial(path, headers);
    await once(viewer, "open");
    const { ticket } = JSON.parse((await pending)[0]);
    const pairing = { ...device, "X-Mirror-Ticket": ticket };
    const remote = dial("/stream", pairing);
    await once(remote, "open");
    await rejects("/stream", pairing);
    const packet = once(viewer, "message");
    remote.send("dom patch");
    assert.equal((await packet)[0].toString(), "dom patch");
    const control = once(remote, "message");
    viewer.send("control");
    assert.equal((await control)[0].toString(), "control");
    const ended = once(viewer, "close");
    await request("/auth/logout", cookie, "POST");
    assert.equal((await ended)[0], 4003);
  },
);

test("image cache evicts by bytes and recent use, and clears between sessions", () => {
  const cache = imageCache();
  for (let i = 0; i < 8; i++) cache.put(i, maxBytes, true);
  assert.ok(cache.get(0));
  cache.put(8, 1, true);
  assert.equal(cache.get(1), undefined);
  assert.ok(cache.get(0));
  cache.clear();
  assert.equal(cache.get(0), undefined);
  for (let i = 0; i <= 256; i++) cache.put(i, 1, true);
  assert.equal(cache.get(0), undefined);
});

test(
  "real CLI transport forwards frames, DOM and deduplicated images, blocks raw methods",
  { timeout: 8500 },
  async (t) => {
    // Bind the test origin to an ephemeral loopback listener.
    const app = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(app, "listening");
    const methods = [];
    const overrides = [];
    const clicks = [];
    const touchChecks = [];
    const picture = Buffer.from("RIFF....WEBPsample");
    const jobs = [
      { key: 2, revision: 1, url: "https://example.invalid/not-loaded" },
      { key: 3, revision: 2, data: picture.toString("base64") },
      { key: 4, revision: 3, data: picture.toString("base64") },
      { key: 5, revision: 4, data: Buffer.from("changed").toString("base64") },
    ];
    const images = jobs.map(({ key, revision }) => [key, revision]);
    app.on("connection", (ws) => {
      let first = true;
      ws.on("message", (raw) => {
        const { id, method, params } = JSON.parse(raw);
        methods.push(method);
        if (method === "Emulation.setDeviceMetricsOverride") {
          overrides.push(params);
          if (params.width === 777) {
            ws.send(JSON.stringify({ id, error: { message: "Rejected" } }));
            return;
          }
        }
        if (method === "Input.dispatchMouseEvent") clicks.push(params);
        if (params.functionDeclaration?.includes("this.confirmTouch"))
          touchChecks.push(params.arguments[0].value);
        if (params.functionDeclaration?.includes("takeImage")) {
          ws.send(
            JSON.stringify({
              id,
              result: { result: { value: jobs.shift() || null } },
            }),
          );
          return;
        }
        const results = {
          "Page.getResourceTree": {
            frameTree: { frame: { id: "frame" }, resources: [] },
          },
          "Page.getFrameTree": { frameTree: { frame: { id: "frame" } } },
          "Page.createIsolatedWorld": { executionContextId: 1 },
          "Runtime.evaluate": { result: { objectId: "observer" } },
          "Runtime.callFunctionOn": {
            result: {
              value: first
                ? {
                    type: "dom",
                    root: 1,
                    width: 10,
                    height: 10,
                    rows: [],
                    images,
                  }
                : null,
            },
          },
        };
        if (method === "Runtime.callFunctionOn") first = false;
        ws.send(JSON.stringify({ id, result: results[method] || {} }));
        if (method === "Page.startScreencast")
          ws.send(
            JSON.stringify({
              method: "Page.screencastFrame",
              params: {
                data: "cG5n",
                metadata: { deviceWidth: 10, deviceHeight: 10 },
                sessionId: 3,
              },
            }),
          );
      });
    });
    t.after(() => {
      for (const ws of app.clients) ws.terminate();
      app.close();
    });
    const { dial, login, request, host } = await fixture(t);
    const stop = start({
      manager: readyManager,
      url: "ws://" + host,
      id: "pc",
      key,
      apps: [{ id: "dsh", label: "DeepSeek Harness" }],
      resolve: async () => "ws://127.0.0.1:" + app.address().port,
      log: () => {},
    });
    t.after(stop);
    const cookie = await login();
    for (
      let i = 0;
      i < 60 && (await request("/api/devices", cookie)).text === "[]";
      i++
    )
      await wait(10);
    const connect = (mode) =>
      dial("/mirror/pc/dsh/" + mode, { Cookie: cookie, Origin: origin });
    const frames = connect("frames");
    const png = await new Promise((resolve, reject) => {
      frames.on("error", reject);
      frames.on("message", (b, binary) => {
        if (binary) resolve(b.toString());
      });
    });
    assert.equal(png, "png");
    frames.send(JSON.stringify({ type: "ping", id: 3 }));
    assert.deepEqual(JSON.parse((await once(frames, "message"))[0]), {
      type: "pong",
      id: 3,
    });
    frames.send(JSON.stringify({ method: "Page.navigate" }));
    frames.send(JSON.stringify({ type: "text", text: "ok" }));
    for (let i = 0; i < 40 && !methods.includes("Input.insertText"); i++)
      await wait(10);
    assert.ok(methods.includes("Input.insertText"));
    assert.ok(!methods.includes("Page.navigate"));
    const replaced = once(frames, "close");
    const dom = connect("dom");
    const patch = once(dom, "message");
    assert.equal((await replaced)[0], 4001);
    const root = JSON.parse((await patch)[0]);
    assert.equal(root.type, "dom");
    dom.send(JSON.stringify({ type: "ping", id: 4 }));
    assert.deepEqual(JSON.parse((await once(dom, "message"))[0]), {
      type: "pong",
      id: 4,
    });
    assert.deepEqual(root.images, images);
    const tap = {
      type: "mouseReleased",
      x: 0.5,
      y: 0.5,
      button: "left",
      buttons: 0,
      clickCount: 1,
      modifiers: 0,
    };
    for (const touchId of [undefined, -1, "bad", 7])
      dom.send(JSON.stringify({ ...tap, touchId }));
    for (let i = 0; i < 50 && !touchChecks.length; i++) await wait(10);
    assert.deepEqual(touchChecks, [7]);
    const packets = [];
    dom.on("message", (data, binary) => {
      if (binary) packets.push(data);
    });
    await wait(150);
    assert.equal(jobs.length, 4, "older viewers do not receive images");
    dom.send('{"type":"images","version":1}');
    for (let i = 0; i < 100 && packets.length < 3; i++) await wait(10);
    assert.equal(packets.length, 3);
    assert.ok(!methods.includes("Page.getResourceContent"));
    assert.deepEqual(
      packets.map((b) => [b.readUInt32BE(), b.readUInt32BE(4)]),
      images.slice(1),
    );
    assert.deepEqual(packets[0].subarray(headerSize), picture);
    assert.equal(packets[1].length, headerSize);
    assert.deepEqual(
      packets[1].subarray(8),
      packets[0].subarray(8, headerSize),
    );
    assert.equal(packets[2].subarray(headerSize).toString(), "changed");
    const ended = once(dom, "close");
    const v2 = dial(
      "/mirror/pc/dsh/frames",
      { Cookie: cookie, Origin: origin },
      "kitedock.v2",
    );
    const info = [];
    await new Promise((resolve) =>
      v2.on("message", (b, binary) =>
        binary ? resolve() : info.push(JSON.parse(b)),
      ),
    );
    await ended;
    assert.equal(info[0].quality, "balanced");
    assert.equal(info[1].seq, 1);
    assert.equal(info[1].canResize, true);
    v2.send(JSON.stringify({ type: "ack", seq: 1 }));
    v2.send(JSON.stringify({ type: "zoom", percent: 0 }));
    v2.send(JSON.stringify({ type: "zoom", percent: 125 }));
    assert.deepEqual(JSON.parse((await once(v2, "message"))[0]), {
      type: "zoom",
      percent: 125,
      failed: false,
    });
    assert.equal(
      methods.filter((m) => m === "Emulation.setDeviceMetricsOverride").length,
      1,
    );
    const resize = (size) =>
      v2.send(JSON.stringify({ type: "viewport", size }));
    const reply = async () => JSON.parse((await once(v2, "message"))[0]);
    resize({ width: 3840, height: 3840 });
    resize({ width: true, height: 500 });
    const size = { width: 430, height: 900 };
    resize({ ...size, mobile: true, scale: 99 });
    assert.deepEqual(await reply(), { type: "viewport", size, failed: false });
    assert.equal(overrides.length, 2);
    assert.deepEqual(overrides.at(-1), {
      width: 344,
      height: 720,
      scale: 1,
      mobile: false,
      deviceScaleFactor: 1,
    });
    v2.send(JSON.stringify({ type: "zoom", percent: 100 }));
    assert.equal((await reply()).percent, 100);
    assert.equal(overrides.at(-1).width, 430);
    resize({ width: 777, height: 500 });
    assert.deepEqual(await reply(), { type: "viewport", size, failed: true });
    v2.send(
      JSON.stringify({
        type: "mousePressed",
        x: 0.5,
        y: 0.75,
        modifiers: 0,
        buttons: 1,
        button: "left",
        clickCount: 1,
      }),
    );
    resize(null);
    assert.deepEqual(await reply(), {
      type: "viewport",
      size: null,
      failed: false,
    });
    assert.equal(clicks.at(-1).x, 215);
    assert.equal(clicks.at(-1).y, 675);
    assert.ok(methods.includes("Emulation.clearDeviceMetricsOverride"));
    methods.length = 0;
    resize(size);
    assert.equal((await reply()).failed, false);
    v2.send(JSON.stringify({ type: "quality", quality: "fast" }));
    assert.equal(JSON.parse((await once(v2, "message"))[0]).quality, "fast");
    const done = once(v2, "close");
    stop();
    await done;
    for (
      let i = 0;
      i < 50 && !methods.includes("Emulation.clearDeviceMetricsOverride");
      i++
    )
      await wait(10);
    assert.ok(methods.includes("Emulation.clearDeviceMetricsOverride"));
  },
);
test("multi-user configuration fails closed for missing or ambiguous grants", () => {
  for (const DEVICE_ACCESS of [
    "",
    "pc:",
    "pc:999",
    `pc:${alice},pc:${bob}`,
    `other:${alice}`,
    "pc:*",
    `pc:${alice}+${bob}:999`,
  ]) {
    assert.throws(() =>
      relay({
        ...env,
        MICROSOFT_ALLOWED_IDS: [alice, bob].join(","),
        DEVICE_ACCESS,
      }),
    );
  }
});
test(
  "only authorized users can list and open a device, including shared devices",
  { timeout: 5000 },
  async (t) => {
    const keys = { first: random(), second: random(), shared: random() };
    const { login, request, dial } = await fixture(t, {
      MICROSOFT_ALLOWED_IDS: [alice, bob].join(","),
      DEVICE_KEYS: Object.entries(keys)
        .map(([id, k]) => id + ":" + digest(k))
        .join(","),
      DEVICE_ACCESS: `first:${alice},second:${bob},shared:${alice}+${bob}`,
    });
    const a = await login(),
      b = await login("second");
    for (const [id, k] of Object.entries(keys)) {
      const agent = dial("/agent", {
        "X-Mirror-Device": id,
        Authorization: "Bearer " + k,
      });
      await once(agent, "open");
      agent.send(JSON.stringify([{ id: "dsh", online: true }]));
      agent.ping();
      await once(agent, "pong");
    }
    const list = async (cookie) =>
      JSON.parse((await request("/api/devices", cookie)).text).map((d) => d.id);
    assert.deepEqual(await list(a), ["first", "shared"]);
    assert.deepEqual(await list(b), ["second", "shared"]);
    function viewer(name, cookie, mode = "dom") {
      return dial("/mirror/" + name + "/dsh/" + mode, {
        Origin: origin,
        Cookie: cookie,
      });
    }
    const mine = viewer("first", a);
    await once(mine, "open");
    for (const mode of ["dom", "frames"]) {
      const [error] = await once(viewer("first", b, mode), "error");
      assert.match(error.message, /403/);
    }
    assert.equal(mine.readyState, 1);
    const shared = viewer("shared", a);
    await once(shared, "open");
    const replaced = once(shared, "close");
    const other = viewer("shared", b);
    await once(other, "open");
    assert.equal((await replaced)[0], 4001);
    await request("/auth/logout", a, "POST");
    assert.equal(other.readyState, 1);
    assert.deepEqual(await list(b), ["second", "shared"]);
  },
);
test("Microsoft allowlist uses verified object IDs and ignores display name or email", async (t) => {
  const { login, begin, request, dial } = await fixture(t, {
    MICROSOFT_ALLOWED_IDS: alice.toUpperCase() + ", " + bob,
    DEVICE_ACCESS: "pc:" + alice,
  });
  const a = await login(),
    b = await login("second");
  const { path, cookie } = await begin();
  assert.equal(
    (await request(path + "denied&login=alice", cookie)).status,
    403,
  );
  const agent = dial("/agent", {
    "X-Mirror-Device": "pc",
    Authorization: "Bearer " + key,
  });
  await once(agent, "open");
  agent.send(JSON.stringify([{ id: "dsh", online: true }]));
  agent.ping();
  await once(agent, "pong");
  const list = await request("/api/devices", a);
  assert.equal(list.headers["x-kitedock-user"], alice);
  assert.deepEqual(JSON.parse((await request("/api/me", b)).text), {
    name: "",
    username: "",
  });
  assert.equal(JSON.parse((await request("/api/me", a)).text).name, "林青");
  assert.equal(JSON.parse(list.text)[0].id, "pc");
  assert.equal((await request("/api/devices", b)).text, "[]");
  const [error] = await once(
    dial("/mirror/pc/dsh/dom", { Cookie: b, Origin: origin }),
    "error",
  );
  assert.match(error.message, /403/);
});
test("Microsoft refuses invalid IDs, clients and broad tenants", () => {
  for (const names of [
    "",
    "*",
    "a,b,",
    "alice@example.org",
    "Alice Smith",
    "@",
  ]) {
    assert.throws(() => relay({ ...env, MICROSOFT_ALLOWED_IDS: names }));
  }
  assert.throws(() => relay({ ...env, MICROSOFT_TENANT_ID: "common" }));
  assert.throws(() => relay({ ...env, MICROSOFT_CLIENT_ID: "unknown" }));
});

import { authorize, verificationPage } from "../src/cli/login.js";
import { pairing } from "../src/relay/pairing.js";
import { settings } from "../src/relay/auth.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("a temporary connection failure does not abandon an active Microsoft pairing", async (t) => {
  let begins = 0,
    polls = 0;
  const handle = random();
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith("/begin")) {
      begins++;
      return Response.json({
        provider: "microsoft",
        handle,
        code: "ABCD1234",
        expires: 90,
      });
    }
    assert.ok(url.endsWith("/poll"));
    assert.equal(options.headers.Authorization, "Bearer " + handle);
    if (++polls === 1)
      throw new TypeError("fetch failed", {
        cause: { code: "UND_ERR_CONNECT_TIMEOUT" },
      });
    if (polls === 2) return new Response("Bad Gateway", { status: 502 });
    return Response.json({
      id: "kd_" + "a".repeat(32),
      key: random(),
      login: alice,
      label: "studio",
    });
  });
  const profile = await authorize(
    origin,
    "studio",
    () => {},
    async () => {},
  );
  assert.equal(profile.login, alice);
  assert.equal(begins, 1);
  assert.equal(polls, 3);
});

function fakeMicrosoft() {
  let now = 0,
    calls = 0;
  return {
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    begin: async () => ({
      user_code: "ABCD1234",
      verification_uri: "https://www.microsoft.com/link",
      device_code: "private",
      expires_in: 900,
      interval: 5,
    }),
    poll: async (id, code) => {
      assert.equal(code, "private");
      if (++calls === 1) return { error: "slow_down" };
      if (calls === 2) return { error: "authorization_pending" };
      return { id_token: "test" };
    },
    profile: async () => ({ id: alice, login: "Alice" }),
  };
}
const auto = {
  MICROSOFT_ALLOWED_IDS: [alice, bob].join(","),
  DEVICE_KEYS: "",
  KITEDOCK_DB: ":memory:",
};
test(
  "CLI Microsoft sign-in, account isolation, browser revoke and CLI logout",
  { timeout: 7000 },
  async (t) => {
    const provider = fakeMicrosoft();
    const { login, dial, request, host } = await fixture(t, auto, provider);
    const url = "http://" + host;
    const a = await login(),
      b = await login("second");
    const d = await authorize(
      url,
      "studio",
      (code, link) => {
        assert.equal(code, "ABCD1234");
        assert.equal(link, "https://www.microsoft.com/link");
      },
      provider.sleep,
    );
    assert.equal(provider.now(), 25000);
    assert.equal(d.login, alice);
    const mine = JSON.parse((await request("/api/paired", a)).text);
    assert.deepEqual(mine.devices, [
      { id: d.id, label: "studio", online: false },
    ]);
    assert.deepEqual(
      JSON.parse((await request("/api/paired", b)).text).devices,
      [],
    );
    const headers = {
      "X-Mirror-Device": d.id,
      Authorization: "Bearer " + d.key,
    };
    const devicesFor = async (cookie) =>
      JSON.parse((await request("/api/devices?offline=1", cookie)).text);
    assert.equal((await devicesFor(a))[0].offline, true);
    assert.deepEqual(await devicesFor(b), []);
    const agent = dial("/agent", headers);
    await once(agent, "open");
    agent.send(JSON.stringify([{ id: "dsh", online: true }]));
    agent.ping();
    await once(agent, "pong");
    assert.equal((await request("/api/devices", b)).text, "[]");
    const rename = (name, extra = {}) =>
      fetch(url + "/api/cli/rename", {
        method: "POST",
        headers: { ...headers, "X-KiteDock-Name": name, ...extra },
      });
    const name = "家里 Mac 1";
    assert.equal((await rename("%zz")).status, 400);
    assert.equal((await rename("bad%0Ascript")).status, 400);
    assert.equal(
      (await rename("intruder", { Authorization: "Bearer " + random() }))
        .status,
      403,
    );
    assert.equal((await rename("intruder", { Cookie: a })).status, 403);
    assert.equal((await rename(encodeURIComponent(name))).status, 200);
    const updated = (await devicesFor(a))[0];
    assert.equal(updated.label, name);
    assert.equal(updated.id, d.id);
    assert.equal(updated.apps[0].busy, false);
    const path = "/mirror/" + d.id + "/dsh/dom";
    assert.match(
      (await once(dial(path, { Cookie: b, Origin: origin }), "error"))[0]
        .message,
      /403/,
    );
    const viewer = dial(path, { Cookie: a, Origin: origin });
    await once(viewer, "open");
    assert.equal((await devicesFor(a))[0].apps[0].busy, true);
    const revoke = "/api/revoke/" + d.id;
    assert.equal((await request(revoke, b, "POST")).status, 403);
    assert.equal(
      (await request(revoke, a, "POST", "https://evil.example")).status,
      403,
    );
    const ended = once(viewer, "close"),
      offline = once(agent, "close");
    assert.equal((await request(revoke, a, "POST")).status, 200);
    assert.equal((await ended)[0], 4004);
    assert.equal((await offline)[0], 4004);
    assert.match(
      (await once(dial("/agent", headers), "error"))[0].message,
      /403/,
    );
    const other = await authorize(url, "studio", () => {}, provider.sleep);
    const out = await fetch(url + "/api/cli/logout", {
      method: "POST",
      headers: {
        "X-Mirror-Device": other.id,
        Authorization: "Bearer " + other.key,
      },
    });
    assert.equal(out.status, 200);
    assert.deepEqual(
      JSON.parse((await request("/api/paired", a)).text).devices,
      [],
    );
  },
);
test("device registration survives restarts, enforces stable ID and rejects stale or replayed grants", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kitedock-"));
  const config = settings({
    ...env,
    ...auto,
    KITEDOCK_DB: join(dir, "test.sqlite"),
  });
  const provider = fakeMicrosoft();
  let registry = pairing(config, provider);
  t.after(() => {
    registry.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const [, request] = await registry.begin("client", "studio");
  assert.equal(request.device_code, undefined);
  assert.equal((await registry.poll(request.handle))[0], 202);
  await provider.sleep(901000);
  assert.equal((await registry.poll(request.handle))[0], 410);
  async function pair(label) {
    const [, flow] = await registry.begin("client", label);
    let result;
    do {
      await provider.sleep(11000);
      result = await registry.poll(flow.handle);
    } while (result[0] === 202);
    assert.equal((await registry.poll(flow.handle))[0], 410);
    return result;
  }
  const [status, d] = await pair("studio");
  assert.equal(status, 200);
  assert.equal((await pair("studio"))[0], 409);
  const [, other] = await pair("笔记本 2");
  assert.equal(registry.rename(d.id, other.label)[0], 409);
  assert.equal(registry.rename(d.id, "工作电脑")[0], 200);
  registry.hide(d.id);
  registry.close();
  registry = pairing(config, provider);
  assert.equal(
    registry
      .list({ owner: alice, account: config.account(alice) })
      .find((row) => row.id === d.id).hidden,
    true,
  );
  assert.equal(registry.get(d.id).credential, digest(d.key));
  assert.equal(registry.get(d.id).label, "工作电脑");
  assert.ok(
    registry.canView({ owner: alice, account: config.account(alice) }, d.id),
  );
  assert.ok(!registry.canView({ owner: alice, account: "123" }, d.id));
  provider.profile = async () => ({ id: otherId, login: "outsider" });
  assert.equal((await pair("unknown"))[0], 403);
  registry.close();
  registry = pairing({ ...config, owners: new Set([bob]) }, provider);
  assert.equal(registry.get(d.id), undefined);
});
test("empty allowlist only shows the signed-in object ID, never a session", async (t) => {
  const { begin, request } = await fixture(t, {
    ...auto,
    MICROSOFT_ALLOWED_IDS: "",
  });
  const { path, cookie } = await begin();
  const result = await request(path + "allowed", cookie);
  assert.equal(result.status, 403);
  assert.ok(result.text.includes(alice));
  assert.equal(result.headers["set-cookie"], undefined);
  assert.equal((await request("/api/devices", cookie)).status, 401);
});

test("CLI accepts only Microsoft verification links for personal or organizational accounts", () => {
  assert.equal(verificationPage(undefined), "https://www.microsoft.com/link");
  for (const link of [
    "https://www.microsoft.com/link",
    "https://microsoft.com/devicelogin",
    "https://www.microsoft.com/devicelogin/",
  ])
    assert.equal(verificationPage(link), link);
  for (const link of [
    null,
    "https://www.microsoft.com.example.org/link",
    "http://microsoft.com/link",
    "https://microsoft.com/link?x=y",
    "https://microsoft.com@evil.example/link",
    "file:///tmp/link",
  ])
    assert.throws(() => verificationPage(link));
});

test("login tabs keep independent cookie bindings and report callback failures", async (t) => {
  const { request, begin } = await fixture(t);
  const a = await begin(),
    b = await begin();
  const both = a.cookie + "; " + b.cookie;
  assert.match(
    (await request(a.path + "allowed", b.cookie)).text,
    /LOGIN_COOKIE/,
  );
  assert.equal((await request(a.path + "allowed", both)).status, 303);
  assert.match((await request(a.path + "allowed", both)).text, /LOGIN_EXPIRED/);
  assert.equal((await request(b.path + "allowed", both)).status, 303);
  const c = await begin();
  assert.match((await request(c.path, c.cookie)).text, /MICROSOFT_CANCELLED/);
});

test("email invitation binds once, survives restart and restricts both web and CLI", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kite-invite-")),
    database = join(dir, "site.sqlite");
  const opts = { ...auto, KITEDOCK_DB: database };
  const provider = fakeMicrosoft();
  provider.profile = async () => ({ id: otherId });
  const { request, begin, login } = await fixture(t, opts, provider);
  let registry = invitations(database, PERSONAL_TENANT);
  t.after(() => {
    registry.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const email = "guest@example.org",
    code = random(),
    body = new URLSearchParams({ email, code }).toString();
  const denied = await begin();
  assert.match(
    (await request(denied.path + "invitee", denied.cookie)).text,
    /NOT_ALLOWED/,
  );
  assert.equal((await request("/invite")).status, 200);
  const invalid = () => request("/auth/invite", "", "POST", origin, body);
  assert.equal((await invalid()).status, 403);
  registry.issue(email, digest(code), Date.now() - 86400001);
  assert.equal((await invalid()).status, 403);
  registry.issue(email, digest(code));
  assert.equal(
    (
      await request(
        "/auth/invite",
        "",
        "POST",
        "https://attacker.example",
        body,
      )
    ).status,
    403,
  );
  const mismatch = await begin(body);
  assert.match(
    (await request(mismatch.path + "denied", mismatch.cookie)).text,
    /INVITE_BIND/,
  );
  const previous = await begin(body);
  registry.issue(email, digest(random()));
  assert.match(
    (await request(previous.path + "invitee", previous.cookie)).text,
    /INVITE_BIND/,
  );
  registry.issue(email, digest(code));
  const a = await begin(body),
    b = await begin(body);
  assert.equal((await request(a.path + "invitee", a.cookie)).status, 303);
  assert.match(
    (await request(b.path + "invitee", b.cookie)).text,
    /INVITE_BIND/,
  );
  assert.equal((await invalid()).status, 403);
  assert.throws(() => registry.issue(email, digest(random())));
  registry.close();
  registry = invitations(database, PERSONAL_TENANT);
  assert.equal(registry.allows(otherId), true);
  const another = invitations(database, clientId);
  assert.equal(another.allows(otherId), false);
  another.close();
  const session = await login("invitee");
  const client = pairing(
    { ...settings({ ...env, ...opts }), invites: registry },
    provider,
  );
  const [, start] = await client.begin("local", "My Mac");
  await provider.sleep(6000);
  await client.poll(start.handle);
  await provider.sleep(15000);
  await client.poll(start.handle);
  await provider.sleep(15000);
  const [status, device] = await client.poll(start.handle);
  assert.equal(status, 200);
  assert.equal(client.get(device.id).owner, otherId);
  assert.equal(
    JSON.parse((await request("/api/paired", session)).text).devices.length,
    1,
  );
  assert.equal(
    JSON.parse((await request("/api/paired", await login())).text).devices
      .length,
    0,
  );
  assert.equal(registry.revoke(email), true);
  assert.equal((await request("/api/devices", session)).status, 401);
  assert.equal(client.get(device.id), undefined);
  client.close();
});

test(
  "large DOM snapshots are delivered in bounded pieces only to opted-in browsers",
  { timeout: 5000 },
  async (t) => {
    const { request, dial, login } = await fixture(t);
    const cookie = await login(),
      device = { Authorization: "Bearer " + key, "X-Mirror-Device": "pc" };
    const agent = dial("/agent", device);
    await once(agent, "open");
    agent.send(JSON.stringify([{ id: "codex", online: true }]));
    for (
      let i = 0;
      i < 30 && (await request("/api/devices", cookie)).text === "[]";
      i++
    )
      await wait(10);
    const original = {
      type: "dom",
      root: 1,
      css: Array.from({ length: 4000 }, () => random()).join(""),
    };
    const data = encodePatch(original, true);
    for (const modern of [true, false]) {
      const pending = once(agent, "message");
      const viewer = dial(
        "/mirror/pc/codex/dom",
        { Cookie: cookie, Origin: origin },
        modern ? ["kitedock.v2", "kitedock.dom.v3"] : ["kitedock.v2"],
      );
      const { ticket, modern: v2 } = JSON.parse((await pending)[0]);
      assert.equal(v2, true);
      const chunks = [],
        progress = [],
        decode = domDecoder((n, total) => {
          assert.equal(total, data.length);
          progress.push(n);
        });
      const done = new Promise((resolve) =>
        viewer.on("message", (m, b) => {
          if (!b) {
            assert.ok(modern);
            assert.equal(JSON.parse(m).type, "desktopReady");
            return;
          }
          chunks.push(m);
          if (!modern || chunks.length === Math.ceil(data.length / 32768))
            resolve();
        }),
      );
      const remote = dial("/stream", { ...device, "X-Mirror-Ticket": ticket });
      await once(remote, "open");
      remote.send(data);
      await done;
      let packet;
      for (const m of chunks) packet = await decode(Uint8Array.from(m).buffer);
      assert.deepEqual(packet, original);
      if (modern) {
        assert.ok(progress.length > 1);
        assert.equal(progress.at(-1), data.length);
      } else assert.deepEqual(chunks, [data]);
      const close = once(viewer, "close");
      remote.close(4012);
      assert.equal((await close)[0], 4012);
    }
    const broken = new ArrayBuffer(12);
    new DataView(broken).setUint8(4, 6);
    await assert.rejects(domDecoder(() => {})(broken), /snapshot size/);
  },
);

test(
  "DOM startup receipts keep a slow viewer live and style reuse respects mutation order",
  { timeout: 6000 },
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const { request, dial, login, host } = await fixture(t);
    const cookie = await login(),
      device = { Authorization: "Bearer " + key, "X-Mirror-Device": "pc" };
    const agent = dial("/agent", device);
    await once(agent, "open");
    agent.send(JSON.stringify([{ id: "codex", online: true }]));
    for (
      let i = 0;
      i < 30 && (await request("/api/devices", cookie)).text === "[]";
      i++
    )
      await wait(10);
    const css = Array.from(
      { length: 24000 },
      (_, i) => ".style-" + i + "{color:blue; padding:" + (i % 100) + "px}",
    ).join("\n");
    async function round(style, known) {
      const pending = once(agent, "message");
      const viewer = new WebSocket(
        "ws://" + host + "/mirror/pc/codex/dom",
        ["kitedock.v2", "kitedock.dom.v3", "kitedock.dom.v4"],
        { autoPong: false, headers: { Origin: origin, Cookie: cookie } },
      );
      t.after(() => viewer.terminate());
      await once(viewer, "open");
      assert.equal(viewer.protocol, "kitedock.dom.v4");
      if (known) {
        viewer.send("dom:css:" + known);
        viewer.ping();
        await once(viewer, "pong");
      }
      const { ticket, modern } = JSON.parse((await pending)[0]);
      assert.equal(modern, true);
      const messages = [];
      viewer.on("message", (m, b) =>
        messages.push(b ? Uint8Array.from(m).buffer : m.toString()),
      );
      const remote = dial("/stream", { ...device, "X-Mirror-Ticket": ticket });
      await once(remote, "open");
      const raw = encodePatch(
        { root: 1, type: "dom", css: style, rows: [] },
        true,
      );
      assert.ok(raw.length > 32768);
      remote.send(raw);
      remote.send('{"type":"dom","rows":[]}');
      for (
        let i = 0;
        i < 100 && messages.at(-1) !== '{"type":"dom","rows":[]}';
        i++
      )
        await wait(10);
      const decode = domDecoder(() => {});
      const packets = [];
      for (const m of messages) {
        const packet = await decode(m);
        if (packet) packets.push(packet);
      }
      assert.deepEqual(
        packets.map((m) => m.type),
        ["desktopReady", "dom", "dom"],
      );
      assert.equal(packets[1].root, 1);
      assert.equal(packets[1].cssDigest, digest(style));
      assert.equal(packets[1].css, known === digest(style) ? undefined : style);
      // No pong can pass the download. Chunk receipts still have a clear uplink.
      async function heartbeat() {
        const ping = Promise.all(
          [agent, remote, viewer].map((ws) => once(ws, "ping")),
        );
        t.mock.timers.tick(20000);
        await ping;
        // Flush the desktop sockets' automatic pongs before advancing fake time.
        await Promise.all(
          [agent, remote].map(async (ws) => {
            ws.ping();
            await once(ws, "pong");
          }),
        );
      }
      for (let i = 0; i < 3; i++) {
        await heartbeat();
        const control = once(remote, "message");
        viewer.send("dom:progress");
        viewer.send("control");
        assert.equal((await control)[0].toString(), "control");
      }
      const closed = once(viewer, "close");
      await heartbeat();
      const next = once(agent, "ping");
      t.mock.timers.tick(20000);
      await next;
      agent.ping();
      await once(agent, "pong");
      assert.equal((await closed)[0], 1006);
    }
    await round(css);
    await round(css, digest(css));
    await round(css + "\n.updated{}", digest(css));
  },
);

test(
  "automatic retries cannot displace another page, but manual takeover still works",
  { timeout: 5000 },
  async (t) => {
    const { dial, login, request } = await fixture(t);
    const headers = { Cookie: await login(), Origin: origin };
    const agent = dial("/agent", {
      Authorization: "Bearer " + key,
      "X-Mirror-Device": "pc",
    });
    await once(agent, "open");
    agent.send('[{"id":"codex","online":true}]');
    for (
      let i = 0;
      i < 40 && (await request("/api/devices", headers.Cookie)).text === "[]";
      i++
    )
      await wait(10);
    const path = "/mirror/pc/codex/frames";
    const open = (type, page) =>
      dial(path, headers, ["kitedock.v2", "kitedock." + type + "." + page]);
    const active = open("viewer", alice);
    await once(active, "open");
    const passive = open("resume", bob);
    assert.equal((await once(passive, "close"))[0], 4001);
    assert.equal(active.readyState, WebSocket.OPEN);
    const old = once(active, "close");
    const recovered = open("resume", alice);
    await once(recovered, "open");
    assert.equal((await old)[0], 4001);
    const replaced = once(recovered, "close");
    const manual = open("viewer", bob);
    await once(manual, "open");
    assert.equal((await replaced)[0], 4001);
    assert.equal(manual.readyState, WebSocket.OPEN);
    const [error] = await once(
      dial("/mirror/pc/opencode/dom", headers),
      "error",
    );
    assert.match(error.message, /403/);
  },
);

test(
  "a slow debugger does not block reporting other apps",
  { timeout: 5000 },
  async (t) => {
    const { host, login, request } = await fixture(t);
    const cookie = await login();
    let ready;
    const pending = new Promise((resolve) => {
      ready = resolve;
    });
    const stop = start({
      url: "ws://" + host,
      id: "pc",
      key,
      log() {},
      apps: [{ id: "codex" }, { id: "dsh" }],
      manager: {
        ...readyManager,
        async status(app) {
          if (app.id === "dsh") await pending;
          return readyManager.status(app);
        },
      },
    });
    t.after(stop);
    for (const expected of [false, true]) {
      let apps;
      for (let i = 0; i < 100; i++) {
        apps = JSON.parse((await request("/api/devices", cookie)).text)[0]
          ?.apps;
        if (apps?.[1].online === expected) break;
        await wait(10);
      }
      assert.deepEqual(
        apps.map((a) => a.online),
        [true, expected],
      );
      ready("ok");
    }
  },
);

test("hiding offline devices preserves credentials and restores only on authenticated reconnect", async (t) => {
  const provider = fakeMicrosoft();
  const { login, dial, request, host } = await fixture(t, auto, provider);
  const a = await login(),
    b = await login("second");
  const d = await authorize(
    "http://" + host,
    "old Mac",
    () => {},
    provider.sleep,
  );
  const hide = "/api/hide/" + d.id,
    restore = "/api/restore/" + d.id;
  const devices = async () =>
    JSON.parse((await request("/api/devices?offline=1", a)).text);
  const managed = async () =>
    JSON.parse((await request("/api/paired", a)).text).devices[0];
  for (const path of [hide, restore]) {
    assert.equal((await request(path, b, "POST")).status, 403);
    assert.equal(
      (await request(path, a, "POST", "https://other.example")).status,
      403,
    );
    assert.equal((await request(path, a)).status, 403);
  }
  assert.equal((await request(hide, a, "POST")).status, 200);
  assert.deepEqual(await devices(), []);
  assert.equal((await managed()).hidden, true);
  assert.equal((await request(restore, a, "POST")).status, 200);
  assert.equal((await devices())[0].offline, true);
  assert.equal((await request(hide, a, "POST")).status, 200);
  const connect = (token) =>
    dial("/agent", {
      "X-Mirror-Device": d.id,
      Authorization: "Bearer " + token,
    });
  await once(connect(random()), "error");
  assert.deepEqual(await devices(), []);
  const agent = connect(d.key);
  await once(agent, "open");
  assert.equal((await request(hide, a, "POST")).status, 409);
  assert.equal((await devices())[0].id, d.id);
  assert.equal((await managed()).hidden, undefined);
  agent.close();
  await once(agent, "close");
  // The client can see its close event before the server processes the FIN.
  for (let i = 0; i < 50 && (await managed()).online; i++) await wait(10);
  assert.equal((await devices())[0].offline, true);
  await request(hide, a, "POST");
  assert.equal((await request("/api/revoke/" + d.id, a, "POST")).status, 200);
  assert.equal(await managed(), undefined);
});

test(
  "management requires the paired OAuth owner, origin, allowed verbs, and the same live connection",
  { timeout: 6000 },
  async (t) => {
    const provider = fakeMicrosoft();
    const { login, dial, request, host } = await fixture(t, auto, provider);
    const owner = await login(),
      other = await login("second");
    const d = await authorize(
      "http://" + host,
      "test",
      () => {},
      provider.sleep,
    );
    const health = (key = d.key, headers = {}) =>
      fetch("http://" + host + "/api/cli/status", {
        method: "POST",
        headers: {
          "X-Mirror-Device": d.id,
          Authorization: "Bearer " + key,
          ...headers,
        },
      });
    assert.equal((await health(random())).status, 403);
    assert.equal((await health(d.key, { Origin: origin })).status, 403);
    assert.equal((await health(d.key, { Cookie: owner })).status, 403);
    assert.deepEqual(await (await health()).json(), {
      online: false,
      apps: [],
    });
    const prefix = "/api/manage/" + d.id + "/codex/";
    const send = (action, cookie = owner, site = origin) =>
      request(prefix + action, cookie, "POST", site);
    assert.equal((await send("start")).status, 409);
    const ws = dial("/agent", {
      "X-Mirror-Device": d.id,
      Authorization: "Bearer " + d.key,
    });
    await once(ws, "open");
    const report = async (row) => {
      ws.send(JSON.stringify([{ id: "codex", online: false, ...row }]));
      ws.ping();
      await once(ws, "pong");
    };
    await report({});
    assert.equal((await send("start")).status, 409);
    await report({ state: "debugOff", enabled: true, version: "0.17.0" });
    const status = await (await health()).json();
    assert.equal(status.online, true);
    assert.equal(status.apps[0].state, "debugOff");
    assert.equal(status.apps[0].version, "0.17.0");
    assert.equal((await send("start", other)).status, 403);
    assert.equal(
      (await send("start", owner, "https://other.example")).status,
      403,
    );
    assert.equal((await send("restart")).status, 400);
    assert.equal((await send("shell")).status, 400);
    const receive = once(ws, "message"),
      pending = send("start");
    const [raw] = await receive;
    const command = JSON.parse(raw);
    assert.equal(command.action, "start");
    assert.equal(command.app, "codex");
    assert.equal((await send("start")).status, 409);
    ws.send(JSON.stringify({ request: random(), result: "ok" }));
    ws.send(JSON.stringify({ request: command.request, result: "changed" }));
    assert.equal(JSON.parse((await pending).text).result, "changed");
    const next = once(ws, "message"),
      stop = send("stop");
    await next;
    ws.close();
    assert.equal((await stop).status, 503);
  },
);

test(
  "VS Code uses separate window tickets, rejects stale IDs and stops the whole app",
  { timeout: 5000 },
  async (t) => {
    const { request, login, dial } = await fixture(t);
    const cookie = await login();
    const headers = { Origin: origin, Cookie: cookie };
    const agent = dial("/agent", {
      Authorization: "Bearer " + key,
      "X-Mirror-Device": "pc",
    });
    await once(agent, "open");
    const windows = ["a", "b"].map((name) => ({
      id: "vscode-" + name.repeat(16),
      label: "VS Code · " + name,
      url: "private",
    }));
    const status = {
      id: "vscode",
      version: "1.0.0",
      state: "ready",
      enabled: true,
      online: true,
      windows,
    };
    agent.send(JSON.stringify([status]));
    const list = async () =>
      JSON.parse((await request("/api/devices?offline=1", cookie)).text)[0]
        ?.apps;
    for (let i = 0; i < 50 && !(await list())?.length; i++) await wait(10);
    const apps = await list();
    assert.deepEqual(
      apps.map((a) => a.id),
      windows.map((w) => w.id),
    );
    assert.doesNotMatch(JSON.stringify(apps), /private|windows/);
    for (const id of ["vscode", "vscode-" + "c".repeat(16)]) {
      const [error] = await once(
        dial("/mirror/pc/" + id + "/dom", headers),
        "error",
      );
      assert.match(error.message, /403/);
    }
    const viewers = [];
    for (const { id } of windows) {
      const pending = once(agent, "message");
      const viewer = dial("/mirror/pc/" + id + "/dom", headers);
      await once(viewer, "open");
      assert.equal(JSON.parse((await pending)[0]).app, id);
      viewers.push(once(viewer, "close"));
      assert.deepEqual(
        (await list()).map((a) => a.busy),
        [true, viewers.length === 2],
      );
    }
    agent.send(JSON.stringify([{ ...status, enabled: false, online: false }]));
    for (const closed of viewers) assert.equal((await closed)[0], 4014);
    assert.deepEqual(
      (await list()).map((a) => a.id),
      ["vscode"],
    );
    assert.doesNotMatch(JSON.stringify(await list()), /VS Code ·/);
    const ended = once(agent, "close");
    agent.send(
      JSON.stringify([
        { ...status, windows: [{ ...windows[0], id: "codex" }] },
      ]),
    );
    assert.equal((await ended)[0], 1008);
  },
);

test(
  "agent resolves only the exact VS Code window selected by the viewer",
  { timeout: 5000 },
  async (t) => {
    const { host, login, request, dial } = await fixture(t);
    const cookie = await login();
    const id = "vscode-0123456789abcdef";
    const selected = [];
    const stop = start({
      manager: readyManager,
      url: "ws://" + host,
      id: "pc",
      key,
      log() {},
      apps: [
        {
          id: "vscode",
          windows: async () => [{ id, label: "VS Code · demo" }],
        },
      ],
      async resolve(app, window) {
        selected.push([app.id, window]);
        throw Error("window closed");
      },
    });
    t.after(stop);
    for (
      let i = 0;
      i < 80 && !(await request("/api/devices", cookie)).text.includes(id);
      i++
    )
      await wait(10);
    const viewer = dial("/mirror/pc/" + id + "/frames", {
      Cookie: cookie,
      Origin: origin,
    });
    assert.equal((await once(viewer, "close"))[0], 4010);
    assert.deepEqual(selected, [["vscode", id]]);
  },
);

test(
  "agents keep sharing older apps with a relay that lacks window support",
  { timeout: 4000 },
  async (t) => {
    const relay = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await once(relay, "listening");
    t.after(() => relay.close());
    let probes = 0;
    const ready = once(relay, "connection");
    const stop = start({
      manager: readyManager,
      url: "ws://127.0.0.1:" + relay.address().port,
      id: "pc",
      key,
      log() {},
      apps: [
        { id: "codex" },
        {
          id: "vscode",
          windows: async () => {
            probes++;
            return [];
          },
        },
      ],
      resolve: async () => "ok",
    });
    t.after(stop);
    const [ws] = await ready;
    const [data] = await once(ws, "message");
    assert.deepEqual(JSON.parse(data), [
      await readyManager.status({ id: "codex" }),
    ]);
    assert.equal(probes, 0);
  },
);

test(
  "a legacy agent reporting a retired app keeps its other apps online",
  { timeout: 5000 },
  async (t) => {
    const { request, login, dial } = await fixture(t);
    const cookie = await login();
    const agent = dial("/agent", {
      Authorization: "Bearer " + key,
      "X-Mirror-Device": "pc",
    });
    await once(agent, "open");
    const rows = ["codex", "dsh", "opencode", "antigravity"].map((id) => ({
      id,
      version: "0.17.0",
      state: "ready",
      enabled: true,
      online: true,
    }));
    agent.send(JSON.stringify(rows));
    let apps;
    for (let i = 0; i < 50; i++) {
      apps = JSON.parse((await request("/api/devices", cookie)).text)[0]?.apps;
      if (apps) break;
      await wait(10);
    }
    assert.deepEqual(
      apps.map((a) => a.id),
      ["codex", "dsh"],
    );
    const headers = { Cookie: cookie, Origin: origin };
    for (const id of ["opencode", "antigravity"]) {
      const [error] = await once(
        dial("/mirror/pc/" + id + "/frames", headers),
        "error",
      );
      assert.match(error.message, /403/);
    }
    const pending = once(agent, "message");
    const viewer = dial("/mirror/pc/codex/dom", headers);
    await once(viewer, "open");
    assert.equal(JSON.parse((await pending)[0]).app, "codex");
    assert.equal(agent.readyState, WebSocket.OPEN);
  },
);
