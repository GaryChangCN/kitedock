import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, utimes } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkUpdate } from "./updates.js";

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "kd-update-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const notices = [],
    calls = [];
  const check = (version) =>
    checkUpdate("0.9.1", {
      directory,
      notify: (text) => notices.push(text),
      request: async (url, options) => {
        calls.push({ url, options });
        if (version === null) throw Error("offline");
        return Response.json({ version });
      },
    });
  const expire = () => utimes(join(directory, "last-update-check"), 1, 1);
  return { check, notices, calls, expire };
}

test("CLI checks only the public stable version once per day and compares numerically", async (t) => {
  const { check, notices, calls, expire } = await fixture(t);
  await check("0.10.0");
  await check("0.10.0");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://registry.npmjs.org/kitedock/latest");
  assert.equal(calls[0].options.redirect, "error");
  assert.equal(calls[0].options.headers, undefined);
  assert.match(
    notices[0],
    /0\.9\.1 → 0\.10\.0.*npm install -g kitedock@latest/,
  );
  for (const version of [
    "0.9.1",
    "0.8.14",
    "1.0.0-beta",
    "1.0.0\ncommand",
    {},
    "99",
  ]) {
    await expire();
    await check(version);
  }
  assert.equal(notices.length, 1);
});

test("offline update checks stay silent and retry after the cooldown", async (t) => {
  const { check, notices, calls, expire } = await fixture(t);
  await check(null);
  await check("0.9.2");
  assert.equal(calls.length, 1);
  assert.deepEqual(notices, []);
  await expire();
  await check("1.0.0");
  assert.equal(notices.length, 1);
});
