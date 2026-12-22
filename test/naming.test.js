import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { labelHeaders, readLabel, validLabel } from "../src/shared/label.js";
test("device names survive header encoding without allowing control characters", () => {
  for (const label of ["studio", "公司 Mac-1", "Laptop_2.0", "家庭电脑"]) {
    assert.ok(validLabel(label));
    const headers = Object.fromEntries(new Headers(labelHeaders(label)));
    assert.equal(readLabel(headers), label);
  }
  for (const invalid of [
    "",
    "  ",
    "a/b",
    "foo\nbar",
    "x".repeat(41),
    "x\x1by",
    "abc\u202e",
    "file://test",
  ])
    assert.ok(!validLabel(invalid));
});
test("CLI rename updates only the label on success and keeps the current profile on conflict", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kd-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, ".kitedock"), { mode: 0o700 });
  const file = join(dir, ".kitedock", "device.json");
  const original = {
    id: "kd_" + "a".repeat(32),
    key: "b".repeat(43),
    label: "old",
    login: "account",
    provider: "microsoft",
    server: "https://mirror.example.org",
  };
  writeFileSync(file, JSON.stringify(original), { mode: 0o600 });
  const mock = join(dir, "mock.mjs");
  writeFileSync(
    mock,
    `globalThis.fetch=async (url,{headers})=>{
 if(url!=="https://mirror.example.org/api/cli/rename"||headers["X-Mirror-Device"]!=="kd_"+"a".repeat(32))throw Error();
 const label=decodeURIComponent(headers["X-KiteDock-Name"]);
 return Response.json({label},{status:label==="家里 Mac"?200:409});
 };`,
  );
  const run = (label) =>
    spawnSync(process.execPath, ["--import", mock, "cli.js", "rename", label], {
      env: { ...process.env, HOME: dir, USERPROFILE: dir },
    });
  assert.equal(run("公司 Mac").status, 1);
  assert.deepEqual(JSON.parse(readFileSync(file)), original);
  assert.equal(run("家里 Mac").status, 0);
  assert.deepEqual(JSON.parse(readFileSync(file)), {
    ...original,
    label: "家里 Mac",
  });
  if (process.platform !== "win32")
    assert.equal(statSync(file).mode & 0o077, 0);
});
