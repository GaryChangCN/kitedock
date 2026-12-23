import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  rm,
  utimes,
  realpath,
  writeFile,
  mkdir,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkUpdate, updateCLI, updateService } from "../src/cli/updates.js";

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
  assert.match(notices[0], /0\.9\.1 → 0\.10\.0.*kitedock update/);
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

test("explicit updates check stable releases and install exactly the checked version", async () => {
  const runs = [],
    messages = [];
  const update = (version, checkOnly = false) =>
    updateCLI("0.14.0", {
      request: async () => Response.json({ version }),
      log: (msg) => messages.push(msg),
      run: (...args) => runs.push(args),
      checkOnly,
    });
  await update("0.14.0");
  await update("0.9.0");
  await update("0.15.0", true);
  assert.match(messages.at(-1), /kitedock update/);
  assert.equal(runs.length, 0);
  await update("1.0.0");
  assert.deepEqual(runs, [
    [
      "npm",
      [
        "install",
        "--global",
        "kitedock@1.0.0",
        "--registry=https://registry.npmjs.org",
        "--ignore-scripts",
      ],
      { stdio: "inherit" },
    ],
  ]);
});

test("failed updates reject bad registry replies and report npm failures", async () => {
  for (const request of [
    async () => Response.json({ version: "2.0.0-beta" }),
    async () => Response.json({ version: "2.0.0 --foo" }),
    async () => new Response(null, { status: 503 }),
    async () => {
      throw Error("offline");
    },
  ]) {
    await assert.rejects(
      updateCLI("1.0.0", { request, run: assert.fail }),
      /无法从 npm/,
    );
  }
  await assert.rejects(
    updateCLI("1.0.0", {
      request: async () => Response.json({ version: "1.0.1" }),
      log: () => {},
      run: () => {
        throw Error("EACCES");
      },
    }),
    /安装失败/,
  );
});

test("dashboard updates only the running global package and verifies installation", async (t) => {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "kd-service-update-")),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const installation = join(directory, "kitedock");
  await mkdir(installation);
  const commands = [];
  const deps = {
    installation,
    request: async (url) => {
      assert.equal(url, "https://registry.npmjs.org/kitedock/latest");
      return Response.json({ version: "1.2.3" });
    },
    run: async (npm, args) => {
      if (args[0] === "root") return { stdout: directory };
      commands.push(args);
    },
  };
  assert.equal(await updateService("1.2.3", deps), "current");
  await assert.rejects(
    updateService("1.0.0", { ...deps, installation: directory }),
    /Global npm/,
  );
  assert.equal(commands.length, 0);
  await writeFile(join(installation, "package.json"), '{"version":"1.0.0"}');
  await assert.rejects(updateService("1.0.0", deps), /mismatch/);
  await writeFile(join(installation, "package.json"), '{"version":"1.2.3"}');
  assert.equal(await updateService("1.0.0", deps), "updated");
  assert.deepEqual(commands[1], [
    "install",
    "--global",
    "kitedock@1.2.3",
    "--registry=https://registry.npmjs.org",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ]);
});
