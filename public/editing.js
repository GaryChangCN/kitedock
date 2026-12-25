// Only these physical shortcuts can produce Blink edit commands.
const bindings = new Map([
  ["copy", "KeyC"],
  ["cut", "KeyX"],
  ["paste", "KeyV"],
  ["selectAll", "KeyA"],
  ["undo", "KeyZ"],
  ["redo", "KeyZ"],
]);
export function operation(code, shift = false) {
  if (shift) return code === "KeyZ" ? "redo" : undefined;
  if (code === "KeyY") return "redo";
  for (const [name, key] of bindings) if (key === code) return name;
}
export function shortcut(op) {
  const code = bindings.get(op);
  if (!code) return;
  const modifiers = op === "redo" ? 12 : 4;
  return {
    code,
    key: code.at(-1).toLowerCase(),
    vk: code.charCodeAt(3),
    modifiers,
  };
}

export function allowedEdit(editor, op) {
  if (!editor) return false;
  // xterm paints its selection on a canvas. Its hidden textarea cannot
  // confirm the selected characters or implement document editing actions.
  if (editor.kind === "terminal")
    return (
      !editor.protected &&
      (op === "copy" ||
        op === "selectAll" ||
        (editor.writable && (op === "insert" || op === "paste")))
    );
  switch (op) {
    case "selectAll":
      return !editor.protected;
    case "copy":
      return !editor.protected && editor.selected > 0;
    case "cut":
      return !editor.protected && editor.selected > 0 && editor.writable;
    case "paste":
    case "insert":
    case "undo":
    case "redo":
      return editor.writable === true;
    default:
      return false;
  }
}
