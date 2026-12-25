import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, realpath, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { updateCLI, updateService } from "../src/cli/updates.js";

test("update checks use the stable npm endpoint without including device or pairing metadata", async () => {
  const notices = [];
  await updateCLI("0.9.1", {
    checkOnly: true,
    request: async (url, options) => {
      assert.equal(url, "https://registry.npmjs.org/kitedock/latest");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers, undefined);
      return Response.json({ version: "0.10.0" });
    },
    log: (msg) => notices.push(msg),
  });
  assert.match(notices.join(" "), /0\.10\.0.*kitedock update/);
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
