import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, SignJWT } from "jose";
import {
  microsoft,
  verifyIdentity,
  identifyMicrosoft,
  deviceProvider,
  PERSONAL_TENANT,
} from "./microsoft.js";
import { settings } from "./auth.js";

const client = "11111111-1111-4111-8111-111111111111";
const oid = "00000000-0000-0000-abcd-abcdef012345";
const { publicKey, privateKey } = await generateKeyPair("RS256");
const config = {
  ...microsoft(client),
  keys: publicKey,
  origin: "https://example.org",
  secret: "fixture",
};
const now = Math.floor(Date.now() / 1000);
const sign = (patch = {}, key = privateKey) =>
  new SignJWT({
    tid: PERSONAL_TENANT,
    sub: "per-app-subject",
    oid,
    iss: config.issuer,
    aud: client,
    exp: now + 300,
    iat: now,
    nbf: now - 10,
    preferred_username: "alice@example.org",
    nonce: "login123",
    ...patch,
  })
    .setProtectedHeader({ alg: "RS256" })
    .sign(key);

test("Microsoft ID tokens require valid signature, audience, tenant, validity and web nonce", async () => {
  const token = await sign();
  assert.deepEqual(await verifyIdentity(config, token, "login123"), {
    id: oid,
  });
  await assert.rejects(verifyIdentity(config, token, "unrelated"));
  for (const changed of [
    { tid: oid },
    { aud: oid },
    { iss: "https://invalid.example" },
    { exp: now - 60 },
    { nbf: now + 120 },
    { oid: undefined },
    { oid: "alice@example.org" },
    { sub: "" },
    { nonce: undefined },
  ]) {
    await assert.rejects(
      verifyIdentity(config, await sign(changed), "login123"),
    );
  }
  const other = await generateKeyPair("RS256");
  await assert.rejects(
    verifyIdentity(config, await sign({}, other.privateKey)),
  );
});

test("Microsoft code and device grants use the same verified identity with minimal scopes", async (t) => {
  const id_token = await sign();
  const pending = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(opts.method, "POST");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.body.get("client_id"), client);
    pending.push({ url, fields: Object.fromEntries(opts.body) });
    if (url.endsWith("/devicecode"))
      return Response.json({ device_code: "local-only" });
    if (opts.body.get("device_code") === "pending")
      return Response.json({ error: "authorization_pending" }, { status: 400 });
    return Response.json({ id_token });
  });
  const web = await identifyMicrosoft(
    config,
    "auth-code",
    "verifier",
    "login123",
  );
  const device = await deviceProvider.begin(config);
  assert.equal(
    (await deviceProvider.poll(config, "pending")).error,
    "authorization_pending",
  );
  const result = await deviceProvider.poll(config, device.device_code);
  assert.deepEqual(await deviceProvider.profile(config, result.id_token), web);
  assert.equal(
    pending[0].url,
    "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
  );
  assert.equal(
    pending[0].fields.redirect_uri,
    config.origin + "/auth/callback",
  );
  assert.equal(pending[0].fields.code_verifier, "verifier");
  assert.equal(pending[0].fields.client_secret, config.secret);
  assert.equal(pending[1].fields.scope, "openid profile");
  assert.equal(
    pending[3].fields.grant_type,
    "urn:ietf:params:oauth:grant-type:device_code",
  );
  assert.ok(pending.slice(1).every((r) => !r.fields.client_secret));
});

test("unconfigured allowlist denies all and tenant changes isolate the same object ID", () => {
  const env = {
    PUBLIC_ORIGIN: config.origin,
    KITEDOCK_DB: ":memory:",
    MICROSOFT_CLIENT_ID: client,
    MICROSOFT_CLIENT_SECRET: "fixture",
  };
  const personal = settings(env);
  assert.equal(personal.owners.size, 0);
  const org = settings({ ...env, MICROSOFT_TENANT_ID: client });
  assert.notEqual(org.account(oid), personal.account(oid));
  assert.equal(
    org.base,
    "https://login.microsoftonline.com/" + client + "/oauth2/v2.0/",
  );
  assert.throws(() =>
    settings({ ...env, MICROSOFT_TENANT_ID: "organizations" }),
  );
});
