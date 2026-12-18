import { test } from "node:test";
import assert from "node:assert/strict";
import { bindKeyboard } from "./public/keyboard.js";

function controller() {
  const keys = Object.assign(new EventTarget(), {
    classList: { add() {}, remove() {} },
    value: "",
  });
  const sent = [];
  const binding = bindKeyboard(
    keys,
    (m) => sent.push(m),
    () => 0,
  );
  function composition(name, data = "") {
    keys.dispatchEvent(
      Object.assign(new Event("composition" + name), { data }),
    );
  }
  function key(type, key, extra = {}) {
    let prevented = false;
    keys["on" + type]({
      type,
      key,
      code: key,
      preventDefault() {
        prevented = true;
      },
      ...extra,
    });
    return prevented;
  }
  return { keys, sent, binding, composition, key };
}

test("Pinyin pre-edit and candidate keys stay local; commit once in either event order", () => {
  for (const trailing of [false, true]) {
    const { keys, sent, composition, key } = controller();
    assert.equal(key("keydown", "Process", { keyCode: 229 }), false);
    composition("start");
    keys.value = "nihao";
    keys.oninput({ isComposing: true });
    for (const k of ["ArrowDown", " ", "Enter", "Backspace", "1"]) {
      assert.equal(key("keydown", k), false);
      key("keyup", k);
    }
    assert.deepEqual(sent, []);
    keys.value = "你好";
    if (!trailing) keys.oninput({ isComposing: true });
    composition("end", "你好");
    if (trailing) {
      keys.value = "你好";
      keys.oninput({ inputType: "insertFromComposition" });
    }
    key("keyup", "Enter");
    assert.deepEqual(sent, [{ type: "text", text: "你好" }]);
    assert.equal(keys.value, "");
    key("keydown", "a");
    keys.value = "a";
    keys.oninput({ inputType: "insertText" });
    assert.equal(sent.at(-1).text, "a");
  }
});

test("IME cancellation, switching input method and session reset do not type into another app", () => {
  const { keys, composition, sent, binding, key } = controller();
  assert.equal(key("keydown", " ", { code: "Space", ctrlKey: true }), false);
  composition("start");
  keys.value = "ni";
  composition("end", "");
  composition("start");
  binding.reset();
  composition("end", "你");
  assert.deepEqual(sent, []);
  for (const type of ["keydown", "keyup"]) assert.ok(key(type, "Enter"));
  assert.deepEqual(
    sent.map((m) => m.type),
    ["keyDown", "keyUp"],
  );
});
