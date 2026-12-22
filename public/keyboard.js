import { operation, shortcut } from "./editing.js";
// Keep the controller's native IME in charge of pre-edit text and candidate keys.
// The remote app only receives committed strings via Input.insertText.
const softKeys = {
  deleteContentBackward: ["Backspace", 8],
  deleteContentForward: ["Delete", 46],
  insertLineBreak: ["Enter", 13],
  insertParagraph: ["Enter", 13],
};

export function bindKeyboard(keys, dispatch, mods, onEdit) {
  const held = new Set();
  let composing = false,
    finishing = false,
    touch = null,
    timer;
  // Some soft keyboards don't emit Backspace on an empty textarea.
  // Give them one local character to delete, never sent to the desktop.
  const marker = "\u200b";
  function clear() {
    keys.value = touch ? marker : "";
  }
  function settle() {
    clearTimeout(timer);
    finishing = false;
  }
  function deliver(message) {
    if (message.type === "edit") return onEdit(message.op);
    dispatch(message);
  }
  function send(message) {
    // Hold early keystrokes until the remote click is confirmed. A blur or
    // another tap discards them rather than typing into the wrong editor.
    if (!touch?.pending) return deliver(message);
    if (touch.pending.length >= 64) return keys.blur();
    touch.pending.push(message);
  }
  function emit(value) {
    if (value) send({ type: "text", text: value });
  }
  function reset() {
    settle();
    composing = false;
    touch = null;
    keys.removeAttribute("inputmode");
    keys.classList.remove("composing");
    clear();
    held.clear();
  }
  function confirmTouch(tap, focused) {
    if (!tap || touch?.tap !== tap) return;
    if (focused !== touch.id) return keys.blur();
    const pending = touch.pending;
    touch.pending = null;
    if (pending) for (const message of pending) deliver(message);
  }
  function focusTouch({ mode, id }, tap) {
    // Older clients have no focus receipts and keep ordered direct input.
    touch = { id, tap, pending: tap ? [] : null };
    keys.inputMode = mode;
    clear();
    keys.focus({ preventScroll: true });
    keys.setSelectionRange(1, 1);
  }
  keys.addEventListener("blur", () => {
    if (touch) reset();
  });
  function value() {
    return touch && keys.value.startsWith(marker)
      ? keys.value.slice(1)
      : keys.value;
  }
  keys.addEventListener("compositionstart", () => {
    settle();
    composing = true;
    keys.classList.add("composing");
  });
  keys.addEventListener("compositionend", (e) => {
    if (!composing) return;
    composing = false;
    keys.classList.remove("composing");
    // Some engines deliver a final input after compositionend, others before.
    // An empty compositionend means cancellation, even if the draft remains.
    finishing = true;
    timer = setTimeout(settle, 0);
    emit(e.data ?? value());
    clear();
  });
  // The hidden textarea drives the remote editor. The visible draft keeps
  // normal local clipboard behavior, including the mobile paste menu.
  function edit(code, shift = false) {
    const op = operation(code, shift);
    if (!op || composing) return;
    if (onEdit) return send({ type: "edit", op });
    for (const type of ["keyDown", "keyUp"]) send({ type, ...shortcut(op) });
  }
  for (const [event, code] of [
    ["copy", "KeyC"],
    ["paste", "KeyV"],
    ["cut", "KeyX"],
  ])
    keys["on" + event] = (e) => {
      e.preventDefault();
      edit(code);
    };
  keys.oninput = (e) => {
    if (e.inputType === "insertFromPaste") return clear();
    if (composing || e.isComposing) return;
    if (!finishing) {
      const action = touch && softKeys[e.inputType];
      if (action) {
        const [key, vk] = action;
        for (const type of ["keyDown", "keyUp"])
          send({ type, key, code: key, vk, modifiers: 0 });
      } else emit(value());
    }
    clear();
    settle();
  };
  keys.onkeydown = keys.onkeyup = (e) => {
    const down = e.type === "keydown";
    if (!down && !held.delete(e.code)) return;
    if (down) {
      if (
        composing ||
        e.isComposing ||
        e.keyCode === 229 ||
        [
          "Dead",
          "Process",
          "Unidentified",
          "Compose",
          "ModeChange",
          "CapsLock",
          "Control",
          "Shift",
          "Meta",
          "Alt",
          "AltGraph",
        ].includes(e.key)
      )
        return;
      // The Enter or Space that selects a candidate must not submit a prompt.
      if (finishing && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        return;
      }
      settle();
      if (e.metaKey || e.ctrlKey) {
        if (e.code === "Space") return;
        if (!e.altKey && operation(e.code, e.shiftKey)) {
          e.preventDefault();
          if (!e.repeat) edit(e.code, e.shiftKey);
          return;
        }
      }
      if (
        e.key.length === 1 &&
        ((!e.metaKey && !e.ctrlKey) || e.getModifierState?.("AltGraph"))
      )
        return;
      held.add(e.code);
    }
    e.preventDefault();
    send({
      type: down ? "keyDown" : "keyUp",
      key: e.key,
      code: e.code,
      vk: e.keyCode,
      modifiers: mods(e),
      repeat: e.repeat,
    });
  };
  return {
    reset,
    edit,
    focusTouch,
    confirmTouch,
    isTouch: () => !!touch,
    isComposing: () => composing,
  };
}
