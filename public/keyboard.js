// Keep the controller's native IME in charge of pre-edit text and candidate keys.
// The remote app only receives committed strings via Input.insertText.
export function bindKeyboard(keys, send, mods) {
  const held = new Set();
  let composing = false,
    finishing = false,
    timer;
  function settle() {
    clearTimeout(timer);
    finishing = false;
  }
  function emit(value) {
    if (value) send({ type: "text", text: value });
  }
  function reset() {
    settle();
    composing = false;
    keys.classList.remove("composing");
    keys.value = "";
    held.clear();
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
    emit(e.data ?? keys.value);
    keys.value = "";
  });
  keys.oninput = (e) => {
    if (composing || e.isComposing) return;
    if (!finishing || e.inputType === "insertFromPaste") emit(keys.value);
    keys.value = "";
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
      if ((e.metaKey || e.ctrlKey) && ["KeyV", "Space"].includes(e.code))
        return;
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
  return { reset, isComposing: () => composing };
}
