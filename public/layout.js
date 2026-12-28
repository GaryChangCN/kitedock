import { boardGrid } from "./board.js";
import { tabId } from "./workspace.js";
import { boundedSize } from "./viewport.js";

const header = 30;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const coordinate = (v) => Number.isFinite(v) && Math.abs(v) <= 1e6;

// Store coordinates relative to the center of the workspace. No device
// labels, project names, snapshots or other remote content belong here.
export function readLayout(raw, ids) {
  const cells = new Map();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {}
  const camera = data?.camera;
  const valid =
    coordinate(camera?.x) &&
    coordinate(camera?.y) &&
    Number.isFinite(camera.scale) &&
    camera.scale >= 0.1 &&
    camera.scale <= 12;
  if (Array.isArray(data?.cells)) {
    for (const { id, x, y, width, height } of data.cells.filter(Boolean)) {
      if (
        ids.has(id) &&
        coordinate(x) &&
        coordinate(y) &&
        Number.isFinite(width) &&
        width > 0 &&
        width <= 16384 &&
        Number.isFinite(height) &&
        height > 0 &&
        height <= 16384
      )
        cells.set(id, { x, y, width, height });
    }
  }
  return {
    cells,
    camera: valid ? { x: camera.x, y: camera.y, scale: camera.scale } : null,
    resume: ids.has(data?.resume) ? data.resume : null,
  };
}

export function centerCells(cells, w, h) {
  const left = Math.min(...cells.map((c) => c.x)),
    top = Math.min(...cells.map((c) => c.y));
  const right = Math.max(...cells.map((c) => c.x + c.width)),
    bottom = Math.max(...cells.map((c) => c.y + c.height + header));
  const scale = clamp(
    Math.min(w / (right - left), h / (bottom - top)),
    0.1,
    12,
  );
  return {
    scale,
    x: (-(left + right) / 2) * scale,
    y: (-(top + bottom - 52) / 2) * scale - 26,
  };
}

function snap(edges, targets, threshold) {
  let best = threshold;
  for (const edge of edges)
    for (const target of targets) {
      const delta = target - edge;
      if (Math.abs(delta) < Math.abs(best)) best = delta;
    }
  return best === threshold ? 0 : best;
}

export function dragCell(cell, edge, dx, dy, others, threshold) {
  let left = cell.x,
    top = cell.y,
    right = left + cell.width,
    bottom = top + cell.height + header;
  const xs = others.flatMap((c) => [c.x, c.x + c.width]),
    ys = others.flatMap((c) => [c.y, c.y + c.height + header]);
  if (!edge) {
    dx += snap([left + dx, right + dx], xs, threshold);
    dy += snap([top + dy, bottom + dy], ys, threshold);
    return { ...cell, x: left + dx, y: top + dy };
  }
  const minW = Math.min(152, cell.width),
    minH = Math.min(92, cell.height) + header;
  if (edge.includes("w"))
    left = clamp(
      left + dx + snap([left + dx], xs, threshold),
      right - 8192,
      right - minW,
    );
  if (edge.includes("e"))
    right = clamp(
      right + dx + snap([right + dx], xs, threshold),
      left + minW,
      left + 8192,
    );
  if (edge.includes("n"))
    top = clamp(
      top + dy + snap([top + dy], ys, threshold),
      bottom - 8192,
      bottom - minH,
    );
  if (edge.includes("s"))
    bottom = clamp(
      bottom + dy + snap([bottom + dy], ys, threshold),
      top + minH,
      top + 8192,
    );
  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top - header,
  };
}

export function bindLayout(
  plane,
  board,
  { windows, active, key, fit, focus, sizeTile },
) {
  let cells = new Map(),
    free = false,
    drag,
    previous,
    timer,
    opened = false;
  let w, h, camera;
  const idOf = (tile) => tabId(tile.tab);
  function save(resume = true) {
    clearTimeout(timer);
    if (!opened || !key() || drag?.moved) return;
    try {
      localStorage.setItem(
        key() + ".layout",
        JSON.stringify({
          resume: resume ? idOf(active()) : null,
          camera,
          cells: free ? [...cells].map(([id, cell]) => ({ id, ...cell })) : [],
        }),
      );
    } catch {}
  }
  function load(ids) {
    let raw;
    try {
      if (key()) raw = localStorage.getItem(key() + ".layout");
    } catch {}
    return readLayout(raw, ids);
  }
  function open() {
    const saved = load(new Set(windows().map(idOf)));
    cells = saved.cells;
    free = cells.size > 0;
    opened = true;
    fit();
    board.moveTo(saved.camera);
    save();
  }
  function close(resume) {
    cancel();
    save(resume);
    opened = false;
    previous = null;
    cells.clear();
  }
  function cameraChanged() {
    if (!opened) return;
    // The board clears its transform before notifying us on exit.
    camera = board.camera;
    clearTimeout(timer);
    timer = setTimeout(save, 160);
  }
  function render(width, height) {
    if (!opened) return;
    w = Math.max(1, width - 16);
    h = Math.max(1, height - 84);
    plane.style.width = w + "px";
    plane.style.height = h + "px";
    const list = windows();
    const ids = new Set(list.map(idOf));
    for (const id of cells.keys()) if (!ids.has(id)) cells.delete(id);
    if (!cells.size) free = false;
    const grid =
      !free || list.length !== cells.size ? boardGrid(w, h, list) : null;
    list.forEach((tile, i) => {
      const id = idOf(tile),
        c = grid?.cells[i];
      if (!free)
        cells.set(id, {
          ...c,
          x: c.x - grid.width / 2,
          y: c.y - grid.height / 2,
        });
      else if (!cells.has(id)) {
        const right = Math.max(
          ...[...cells.values()].map((other) => other.x + other.width),
        );
        cells.set(id, { ...c, x: right + 12, y: -c.height / 2 });
      }
      const cell = cells.get(id);
      const style = tile.node.style;
      style.setProperty("--left", cell.x + w / 2 + "px");
      style.setProperty("--top", cell.y + h / 2 + "px");
      style.setProperty("--width", cell.width + "px");
      style.setProperty("--height", cell.height + "px");
      sizeTile(tile, cell.width, cell.height);
    });
  }
  function center() {
    previous = null;
    if (opened && free && cells.size)
      return centerCells([...cells.values()], w, h);
  }
  document.getElementById("arrange").onclick = () => {
    free = false;
    previous = null;
    fit();
    board.moveTo();
    save();
  };
  function find(event) {
    const node = event.target.closest(".tile");
    return windows().find((t) => t.node === node);
  }
  function title(event) {
    const bar = event.target.closest(".caption");
    // The inactive title's pseudo-element also covers its remote content.
    return bar && event.clientY <= bar.getBoundingClientRect().bottom;
  }
  plane.addEventListener("dblclick", (e) => {
    if (!opened || !title(e) || plane.parentElement.classList.contains("hand"))
      return;
    const tile = find(e);
    if (!tile?.live) return;
    if (previous?.id === idOf(tile) && previous.zoomed === board.camera) {
      board.moveTo(previous.camera);
      previous = null;
    } else {
      const zoomed = centerCells([cells.get(idOf(tile))], w, h);
      previous = { id: idOf(tile), camera: board.camera, zoomed };
      board.moveTo(zoomed);
    }
  });
  plane.addEventListener("pointerdown", (e) => {
    const edge = e.target.dataset.edge;
    if (
      !opened ||
      !e.isPrimary ||
      e.button !== 0 ||
      drag ||
      (!edge && !title(e))
    )
      return;
    const tile = find(e);
    if (!tile) return;
    // Keep normal title clicks and double clicks, but capture a drag locally.
    const handle = e.target.closest(".grip,.caption");
    handle.setPointerCapture(e.pointerId);
    drag = {
      tile,
      edge,
      handle,
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      cell: cells.get(idOf(tile)),
      scale: board.camera.scale,
    };
  });
  plane.addEventListener("pointermove", (e) => {
    if (drag?.id !== e.pointerId) return;
    const { tile, edge, cell, scale } = drag;
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    if (!drag.moved) {
      drag.moved = true;
      drag.wasFree = free;
      free = true;
      previous = null;
      if (tile.live) focus(tile, true);
      tile.node.classList.add("arranging");
    }
    const others = [...cells]
      .filter(([id]) => id !== idOf(tile))
      .map(([, cell]) => cell);
    const next = dragCell(
      cell,
      edge,
      dx / scale,
      dy / scale,
      others,
      e.altKey ? 0 : 7 / scale,
    );
    cells.set(idOf(tile), next);
    if (edge && tile.live && tile.canResize && !e.shiftKey) {
      const base = tile.appliedSize || {
        width: (tile.width * tile.remoteZoom) / 100,
        height: (tile.height * tile.remoteZoom) / 100,
      };
      const displayScale = Math.min(
        cell.width / base.width,
        cell.height / base.height,
      );
      drag.size = boundedSize(
        Math.round(next.width / displayScale),
        Math.round(next.height / displayScale),
      );
      tile.caption.querySelector("span").textContent =
        drag.size.width + " × " + drag.size.height;
    } else {
      drag.size = null;
      if (edge && tile.live) {
        const ratio = tile.width / tile.height;
        if (
          !/[ew]/.test(edge) ||
          (edge.length === 2 && Math.abs(dy) > Math.abs(dx))
        ) {
          next.width = next.height * ratio;
        } else next.height = next.width / ratio;
        if (edge.includes("w")) next.x = cell.x + cell.width - next.width;
        if (edge.includes("n")) next.y = cell.y + cell.height - next.height;
        tile.caption.querySelector("span").textContent = "本地缩放";
      }
    }
    fit();
  });
  function finish(apply) {
    if (!drag) return;
    const { tile, moved, wasFree, size, cell, handle, id } = drag;
    drag = null;
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    if (!moved) return;
    tile.node.classList.remove("arranging");
    if (tile.live)
      tile.caption.querySelector("span").textContent =
        tile === active() ? "控制中" : "实时";
    if (!apply) {
      cells.set(idOf(tile), cell);
      free = wasFree;
      fit();
      return;
    }
    if (size && tile.live) tile.setViewport?.(size);
    save();
  }
  function cancel() {
    finish(false);
  }
  plane.addEventListener("pointerup", (e) => {
    if (drag?.id === e.pointerId) finish(true);
  });
  for (const name of ["pointercancel", "lostpointercapture"])
    plane.addEventListener(name, (e) => {
      if (drag?.id === e.pointerId) cancel();
    });
  return { open, close, render, center, cameraChanged, cancel, load };
}
