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

test("the guide only launches and shares the selected apps on loopback", () => {
  const flags =
    " --args --remote-debugging-address=127.0.0.1 --remote-debugging-port=0";
  const codex = "open -a Codex" + flags;
  const dsh = 'open -a "DeepSeek Harness"' + flags;
  assert.deepEqual(shareCommands("codex"), [codex, "kitedock codex"]);
  assert.deepEqual(shareCommands("dsh"), [dsh, "kitedock dsh"]);
  assert.deepEqual(shareCommands("all"), [codex, dsh, "kitedock all"]);
  assert.throws(() => shareCommands("other"), /Unknown app/);
});
