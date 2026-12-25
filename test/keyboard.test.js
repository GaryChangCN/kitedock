import { test } from "node:test";
import assert from "node:assert/strict";
import { bindKeyboard } from "../public/keyboard.js";
import { allowedEdit, shortcut } from "../public/editing.js";

test("edit policy protects selections and restricts commands to supported shortcuts", () => {
  const readOnly = { selected: 3, writable: false };
  assert.ok(allowedEdit(readOnly, "copy"));
  assert.ok(allowedEdit(readOnly, "selectAll"));
  for (const op of ["paste", "cut", "insert", "undo", "redo"])
    assert.equal(allowedEdit(readOnly, op), false);
  const password = { protected: true, selected: 3, writable: true };
  for (const op of ["copy", "cut", "selectAll"])
    assert.equal(allowedEdit(password, op), false);
  assert.equal(allowedEdit(null, "paste"), false);
  assert.equal(allowedEdit(password, "delete"), false);
  assert.equal(shortcut("constructor"), undefined);
  assert.deepEqual(shortcut("redo"), {
    code: "KeyZ",
    key: "z",
    vk: 90,
    modifiers: 12,
  });
});

function controller(onEdit) {
  const keys = Object.assign(new EventTarget(), {
    classList: { add() {}, remove() {} },
    value: "",
    focus() {},
    blur() {
      this.dispatchEvent(new Event("blur"));
    },
    setSelectionRange() {},
    removeAttribute(name) {
      if (name === "inputmode") delete this.inputMode;
    },
  });
  const sent = [];
  const binding = bindKeyboard(
    keys,
    (m) => sent.push(m),
    () => 0,
    onEdit,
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

test("touch keyboards insert committed text and forward input-only delete and enter", () => {
  const { keys, sent, binding, composition, key } = controller();
  binding.focusTouch({ mode: "email", id: 6 });
  assert.equal(keys.inputMode, "email");
  const placeholder = keys.value;
  assert.equal(placeholder.length, 1);
  keys.value += "a";
  keys.oninput({ inputType: "insertText" });
  composition("start");
  keys.value += "ni";
  keys.oninput({ isComposing: true });
  composition("end", "你");
  keys.oninput({ inputType: "insertFromComposition" });
  assert.deepEqual(sent.splice(0), [
    { type: "text", text: "a" },
    { type: "text", text: "你" },
  ]);
  for (const [inputType, name] of [
    ["deleteContentBackward", "Backspace"],
    ["insertLineBreak", "Enter"],
  ]) {
    key("keydown", "Unidentified", { keyCode: 229 });
    keys.value = name === "Enter" ? placeholder + "\n" : "";
    keys.oninput({ inputType });
    key("keyup", "Unidentified");
    assert.deepEqual(
      sent.splice(0).map((m) => [m.type, m.key]),
      [
        ["keyDown", name],
        ["keyUp", name],
      ],
    );
    assert.equal(keys.value, placeholder);
  }
  keys.dispatchEvent(new Event("blur"));
  assert.equal(keys.value, "");
  assert.equal(keys.inputMode, undefined);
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

test("early input is only released for the latest confirmed touch editor", () => {
  const { keys, sent, binding } = controller();
  function type(tap, id, value) {
    binding.focusTouch({ mode: "text", id }, tap);
    keys.value += value;
    keys.oninput({ inputType: "insertText" });
  }
  type(1, 21, "discard");
  type(2, 22, "你好");
  binding.confirmTouch(1, 21);
  assert.deepEqual(sent, []);
  binding.confirmTouch(2, 22);
  binding.confirmTouch(2, 22);
  assert.deepEqual(sent.splice(0), [{ type: "text", text: "你好" }]);
  binding.confirmTouch(2, null);
  assert.ok(!binding.isTouch());
  type(3, 23, "wrong field");
  binding.confirmTouch(3, 22);
  assert.ok(!binding.isTouch());
  type(4, 23, "cancel");
  binding.reset();
  binding.confirmTouch(4, 23);
  assert.deepEqual(sent, []);
});

test("copy and paste target the Mac once without reading controller text", () => {
  const { key, keys, sent } = controller();
  for (const mod of ["ctrlKey", "metaKey"]) {
    for (const letter of ["C", "V"]) {
      const code = "Key" + letter;
      const opts = { [mod]: true, code };
      assert.ok(key("keydown", letter.toLowerCase(), opts));
      key("keydown", letter.toLowerCase(), { ...opts, repeat: true });
      key("keyup", letter.toLowerCase(), opts);
      assert.deepEqual(
        sent.splice(0).map((m) => [m.type, m.code, m.modifiers]),
        [
          ["keyDown", code, 4],
          ["keyUp", code, 4],
        ],
      );
    }
  }
  let prevented = false;
  keys.onpaste({
    preventDefault() {
      prevented = true;
    },
  });
  keys.value = "controller clipboard";
  keys.oninput({ inputType: "insertFromPaste" });
  assert.ok(prevented);
  assert.equal(keys.value, "");
  assert.deepEqual(
    sent.map((m) => m.code),
    ["KeyV", "KeyV"],
  );
});

test("a queued paste is dropped when the remote editor did not get focus", () => {
  const { binding, sent } = controller();
  binding.focusTouch({ id: 3, mode: "text" }, 1);
  binding.edit("KeyV");
  assert.deepEqual(sent, []);
  binding.confirmTouch(1, 4);
  assert.deepEqual(sent, []);
});

test("toolbar and keyboard use named operations only after confirmed focus", () => {
  const ops = [];
  const { key, keys, binding, sent } = controller((op) => ops.push(op));
  for (const [code, shiftKey, op] of [
    ["KeyA", false, "selectAll"],
    ["KeyX", false, "cut"],
    ["KeyZ", false, "undo"],
    ["KeyZ", true, "redo"],
    ["KeyY", false, "redo"],
    ["KeyV", false, "paste"],
    ["KeyC", false, "copy"],
  ]) {
    const opts = { code, ctrlKey: true, shiftKey };
    assert.ok(key("keydown", code.at(-1), opts));
    key("keyup", code.at(-1), opts);
    assert.deepEqual(ops.splice(0), [op]);
  }
  binding.focusTouch({ mode: "text", id: 2 }, 7);
  keys.onpaste({ preventDefault() {} });
  assert.deepEqual(ops, []);
  binding.confirmTouch(7, 2);
  assert.deepEqual(ops, ["paste"]);
  assert.deepEqual(sent, []);
});

test("terminal selection belongs to xterm and never enables cut or undo on its input helper", () => {
  const terminal = { kind: "terminal", selected: 0, writable: true };
  for (const op of ["copy", "insert", "paste", "selectAll"])
    assert.equal(allowedEdit(terminal, op), true);
  for (const op of ["cut", "undo", "redo"])
    assert.equal(allowedEdit(terminal, op), false);
  assert.equal(allowedEdit({ ...terminal, protected: true }, "copy"), false);
});
