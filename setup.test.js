import assert from "node:assert/strict";
import test from "node:test";
import { loginCommand, shareCommands } from "./public/setup.js";
import { origin } from "./login.js";

test("the guide uses the relay HTTPS origin including its port", () => {
  for (const site of [
    "https://mirror.example.org",
    "https://nas.example.org:9443",
  ]) {
    assert.equal(loginCommand(site), "kitedock login " + origin(site));
  }
  assert.equal(
    loginCommand("https://[::1]:8443"),
    "kitedock login 'https://[::1]:8443'",
  );
  for (const invalid of [
    "http://localhost",
    "https://a.example/?a=b",
    "https://a.example;echo",
    "https://a.example$(id)",
  ]) {
    assert.equal(loginCommand(invalid), null);
  }
});

test("the guide needs only the share command for debugger apps", () => {
  for (const scope of ["codex", "dsh", "all"])
    assert.deepEqual(shareCommands(scope), ["kitedock " + scope]);
  assert.deepEqual(shareCommands("opencode"), [
    "open -a OpenCode",
    "kitedock opencode",
  ]);
  assert.deepEqual(shareCommands("antigravity"), [
    "open -a Antigravity",
    "kitedock antigravity",
  ]);
  assert.throws(() => shareCommands("other"), /Unknown app/);
});
