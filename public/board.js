// All coordinates here are local CSS pixels relative to the viewport center.
// Input mapping uses the transformed surface rect, including fractional zoom.
export function magnify(state, from, to, ratio) {
  const scale = Math.min(12, Math.max(0.1, state.scale * ratio));
  return {
    scale,
    x: to.x + (state.x - from.x) * (scale / state.scale),
    y: to.y + (state.y - from.y) * (scale / state.scale),
  };
}

export function bindBoard(view, surface, cancelTouch, changed) {
  const $ = (id) => document.getElementById(id);
  const home = { x: 0, y: 0, scale: 1 };
  const pointers = new Map();
  let enabled = false,
    hand = false,
    moving = false,
    state = home;

  function draw(next, toggled = false) {
    state = next;
    const { x, y, scale } = state;
    surface.style.transform = enabled
      ? `translate(${x}px, ${y}px) scale(${scale})`
      : "";
    $("boardFit").textContent = Math.round(scale * 100) + "%";
    $("boardOut").disabled = scale <= 0.1;
    $("boardIn").disabled = scale >= 12;
    changed(toggled);
  }
  function cancel() {
    pointers.clear();
    moving = false;
    view.classList.remove("moving");
  }
  function setHand(value) {
    hand = value;
    view.classList.toggle("hand", hand);
    $("hand").setAttribute("aria-pressed", hand);
  }
  function toggle(value) {
    enabled = value;
    cancel();
    setHand(false);
    view.classList.toggle("board", enabled);
    $("board").setAttribute("aria-pressed", enabled);
    $("boardTools").hidden = !enabled;
    draw(home, true);
  }
  $("board").onclick = () => toggle(!enabled);
  $("boardExit").onclick = () => toggle(false);
  $("hand").onclick = () => setHand(!hand);
  $("boardFit").onclick = () => draw(home);
  $("boardIn").onclick = () => draw(magnify(state, home, home, 1.25));
  $("boardOut").onclick = () => draw(magnify(state, home, home, 0.8));

  function point(e) {
    const r = view.getBoundingClientRect();
    return {
      x: e.clientX - r.left - r.width / 2,
      y: e.clientY - r.top - r.height / 2,
    };
  }
  function span() {
    const [a, b] = pointers.values();
    if (!b) return { ...a, distance: 1 };
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    };
  }
  function background(e) {
    return !e.target.closest(".surface, .caption");
  }
  function consume(e) {
    e.preventDefault();
    e.stopPropagation();
  }
  view.addEventListener(
    "pointerdown",
    (e) => {
      if (!enabled) return;
      const touch = e.pointerType === "touch";
      if (
        !touch &&
        !(e.button === 1 || (e.button === 0 && (hand || background(e))))
      )
        return;
      pointers.set(e.pointerId, point(e));
      if (touch && !moving && !hand && !background(e) && pointers.size === 1)
        return;
      cancelTouch();
      moving = true;
      view.classList.add("moving");
      view.setPointerCapture(e.pointerId);
      consume(e);
    },
    true,
  );
  view.addEventListener(
    "pointermove",
    (e) => {
      if (!enabled) return;
      if (!pointers.has(e.pointerId)) {
        if (hand && !e.buttons) consume(e);
        return;
      }
      const from = span();
      pointers.set(e.pointerId, point(e));
      if (!moving) return;
      const to = span();
      draw(magnify(state, from, to, to.distance / from.distance));
      consume(e);
    },
    true,
  );
  function end(e) {
    if (!pointers.delete(e.pointerId) || !moving) return;
    consume(e);
    // A remaining finger must never become a click after a pinch.
    if (!pointers.size) cancel();
  }
  for (const name of ["pointerup", "pointercancel"])
    view.addEventListener(name, end, true);
  view.addEventListener(
    "wheel",
    (e) => {
      if (!enabled || !(hand || e.ctrlKey || e.metaKey || background(e)))
        return;
      consume(e);
      const at = point(e);
      const delta =
        e.deltaY *
        (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? view.clientHeight : 1);
      draw(
        magnify(state, at, at, Math.exp(-delta * (e.ctrlKey ? 0.01 : 0.002))),
      );
    },
    { capture: true, passive: false },
  );
  return {
    get enabled() {
      return enabled;
    },
    cancel,
    open: () => toggle(true),
    reset: () => draw(home, true),
    close: () => toggle(false),
  };
}

// Choose the largest equal-sized desktop previews that fit at 100%.
// Reserve room for the caption, gutters and the floating controls.
export function boardGrid(width, height, count) {
  let best;
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    const w = (width - 12 * (columns - 1)) / columns;
    const h = (height - 12 * (rows - 1)) / rows - 30;
    const size = Math.min(w, h * 1.6);
    if (!best || size > best.size) best = { columns, rows, size };
  }
  const { columns, rows } = best;
  const cellWidth = Math.max(100, Math.floor(best.size));
  const cellHeight = Math.floor(cellWidth / 1.6);
  return {
    columns,
    cellWidth,
    cellHeight,
    width: columns * cellWidth + (columns - 1) * 12,
    height: rows * (cellHeight + 30) + (rows - 1) * 12,
  };
}
