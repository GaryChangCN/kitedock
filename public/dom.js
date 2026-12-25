import { headerSize, imageCache, maxBytes } from "./images.js";

// Test the hit element itself before walking up. isContentEditable inherits
// through spans and paragraphs but stops at contenteditable="false" islands.
function editorAt(el) {
  if (
    el?.nodeType !== 1 ||
    el.closest('[inert], [aria-disabled="true"], [aria-readonly="true"]')
  )
    return null;
  // Monaco and xterm render text separately from their keyboard target.
  if (el.matches(".native-edit-context")) return el;
  if (el.closest(".view-lines,.view-overlays,.xterm-screen")) {
    const widget = el.closest(".monaco-editor,.xterm");
    const input = widget?.querySelector(
      ".native-edit-context, textarea.inputarea, textarea.xterm-helper-textarea",
    );
    if (input && input !== el) return editorAt(input);
  }
  if (el.matches("input, textarea")) {
    if (el.readOnly || el.matches(":disabled")) return null;
    return /^(textarea|text|search|email|tel|url|number|password)$/.test(
      el.type,
    )
      ? el
      : null;
  }
  if (
    !el.isContentEditable ||
    el.closest("button, select, a[href], [role=button]")
  )
    return null;
  while (el.parentElement?.isContentEditable) el = el.parentElement;
  return el;
}

// A form control's value is not a DOM text node. Measure it in the
// script-free mirror using its own font, wrapping and scroll offsets.
// Never focus the mirror or put the selection on the local clipboard.
function fieldRects(el, state) {
  const doc = el.ownerDocument,
    view = doc.defaultView;
  const css = view.getComputedStyle(el),
    box = el.getBoundingClientRect();
  if (!box.width || !box.height || !el.offsetWidth || !el.offsetHeight)
    return [];
  const sx = box.width / el.offsetWidth,
    sy = box.height / el.offsetHeight;
  const left = box.left + el.clientLeft * sx,
    top = box.top + el.clientTop * sy;
  const right = left + el.clientWidth * sx,
    bottom = top + el.clientHeight * sy;
  const multi = el.localName === "textarea";
  const ghost = doc.createElement("div");
  const set = (k, v) => ghost.style.setProperty(k, v, "important");
  set("all", "initial");
  for (const prop of [
    "font-family",
    "font-size",
    "font-style",
    "font-weight",
    "font-stretch",
    "font-variant",
    "font-kerning",
    "font-feature-settings",
    "letter-spacing",
    "word-spacing",
    "tab-size",
    "text-indent",
    "text-align",
    "text-transform",
    "line-height",
    "direction",
    "unicode-bidi",
    "word-break",
    "overflow-wrap",
    "padding-left",
    "padding-right",
    "padding-top",
    "padding-bottom",
  ])
    set(prop, css.getPropertyValue(prop));
  // Blink already includes horizontal padding in an input's clientLeft
  // and excludes it from clientWidth, unlike a textarea.
  if (!multi && el.clientLeft > parseFloat(css.borderLeftWidth) + 0.5) {
    set("padding-left", "0");
    set("padding-right", "0");
  }
  set("position", "fixed");
  set("left", "0");
  set("top", "0");
  set("display", "block");
  set("visibility", "hidden");
  set("pointer-events", "none");
  set("box-sizing", "border-box");
  set("width", el.clientWidth + "px");
  set("white-space", multi ? css.whiteSpace : "pre");
  const text = doc.createTextNode(el.value + "\u200b");
  ghost.append(text);
  doc.body.append(ghost);
  try {
    const range = doc.createRange();
    range.setStart(text, state.start);
    range.setEnd(text, state.end);
    const collapsed = state.start === state.end;
    const origin = ghost.getBoundingClientRect();
    const scrollX = state.scrollX ?? el.scrollLeft,
      scrollY = state.scrollY ?? el.scrollTop;
    const rects = [];
    for (const rect of range.getClientRects()) {
      let x = left + (rect.left - origin.left - scrollX) * sx;
      let y = multi
        ? top + (rect.top - origin.top - scrollY) * sy
        : (top + bottom - rect.height * sy) / 2;
      const end = Math.min(right, x + rect.width * sx);
      const base = Math.min(bottom, y + rect.height * sy);
      if (x > right || (collapsed && x < left - 1)) continue;
      x = Math.max(left, x);
      y = Math.max(top, y);
      if (base <= y || (!collapsed && end <= x)) continue;
      rects.push({
        x,
        y,
        width: end - x,
        height: base - y,
        color: css.caretColor === "auto" ? css.color : css.caretColor,
      });
      if (collapsed || rects.length === 256) break;
    }
    return rects;
  } finally {
    ghost.remove();
  }
}

// Build inert nodes in an isolated, script-free frame. Do not parse remote markup.
export function mirrorDOM(frame) {
  const doc = frame.contentDocument;
  const caret = frame.parentElement.querySelector(".caret");
  let lastPosition;
  function drawCaret({ caret: point, width, height }) {
    caret.hidden = !point;
    if (!point) return;
    const left = (100 * point.x) / width + "%";
    const top = (100 * point.y) / height + "%";
    const position = left + top;
    if (lastPosition !== position) {
      lastPosition = position;
      caret.style.left = left;
      caret.style.top = top;
      for (const animation of caret.getAnimations()) animation.currentTime = 0;
    }
    caret.style.height = (100 * point.height) / height + "%";
    caret.style.backgroundColor = point.color;
  }
  const style = doc.createElement("style");
  doc.head.replaceChildren(style);
  const surface = frame.parentElement;
  const marks = document.createElement("div");
  marks.className = "field-selection";
  marks.setAttribute("aria-hidden", "true");
  surface.insertBefore(marks, caret);
  function paintField(packet) {
    marks.replaceChildren();
    const state = packet.editor;
    if (
      !Number.isInteger(state?.start) ||
      !Number.isInteger(state?.end) ||
      state.protected
    )
      return drawCaret(packet);
    const el = nodes.get(state.id);
    if (
      !el?.matches?.("input:not([type=password]),textarea") ||
      state.start < 0 ||
      state.end < state.start ||
      state.end > el.value.length
    )
      return drawCaret(packet);
    const rects = fieldRects(el, state);
    if (state.start === state.end) {
      return drawCaret({
        width: packet.width,
        height: packet.height,
        caret: state.writable && rects[0],
      });
    }
    caret.hidden = true;
    for (const rect of rects) {
      const piece = document.createElement("i");
      for (const [prop, v] of [
        ["left", rect.x / packet.width],
        ["top", rect.y / packet.height],
        ["width", rect.width / packet.width],
        ["height", rect.height / packet.height],
      ])
        piece.style[prop] = v * 100 + "%";
      marks.append(piece);
    }
  }
  const view = frame.contentWindow;
  const nodes = new Map([[0, doc.documentElement]]);
  const nodeKeys = new WeakMap([[doc.documentElement, 0]]);
  function discard(node) {
    const key = nodeKeys.get(node);
    if (key !== undefined) {
      release(key);
      if (previews.has(key)) removePreview(key);
      nodes.delete(key);
    }
  }
  const images = imageCache();
  const previews = new Map();
  function removePreview(key) {
    const preview = previews.get(key);
    preview.img.remove();
    preview.pending = null;
    if (preview.url) URL.revokeObjectURL(preview.url);
    previews.delete(key);
  }
  // Keep the last decoded frame visible, including while moving a preview.
  // A late decode must not paint over a newer revision or a removed panel.
  async function paintPreview(preview, blob) {
    const next = new Image();
    next.className = "preview";
    next.alt = "";
    const revision = preview.revision;
    const url = URL.createObjectURL(blob);
    preview.pending = next;
    next.src = url;
    try {
      await next.decode();
      if (preview.pending !== next || preview.revision !== revision) return;
      next.style.cssText = preview.img.style.cssText;
      preview.img.replaceWith(next);
      if (preview.url) URL.revokeObjectURL(preview.url);
      preview.img = next;
      preview.url = url;
    } catch {
      // Keep the good frame on a malformed or interrupted image.
    } finally {
      if (preview.pending === next) preview.pending = null;
      if (preview.url !== url) URL.revokeObjectURL(url);
    }
  }
  function clearPreviews() {
    for (const key of previews.keys()) removePreview(key);
  }
  function placePreviews(packet) {
    // A geometry update changes revisions for all previews. Move existing
    // images in place while waiting for their next capture.
    const keep = new Set();
    for (const [key, revision, left, top, width, height] of packet.previews) {
      if (!nodes.has(key)) continue;
      keep.add(key);
      let preview = previews.get(key);
      if (!preview) {
        const img = document.createElement("img");
        img.className = "preview";
        img.alt = "";
        surface.insertBefore(img, caret);
        preview = { img };
        previews.set(key, preview);
      }
      preview.revision = revision;
      const { style } = preview.img;
      style.left = (left * 100) / packet.width + "%";
      style.top = (top * 100) / packet.height + "%";
      style.width = (width * 100) / packet.width + "%";
      style.height = (height * 100) / packet.height + "%";
    }
    for (const key of previews.keys()) if (!keep.has(key)) removePreview(key);
  }
  const revisions = new Map();
  const urls = new Map();
  function release(key) {
    if (urls.has(key)) {
      URL.revokeObjectURL(urls.get(key));
      urls.delete(key);
      nodes.get(key)?.removeAttribute("src");
    }
    revisions.delete(key);
  }
  function image(buffer) {
    if (
      buffer.byteLength < headerSize ||
      buffer.byteLength > headerSize + maxBytes
    )
      return;
    const header = new DataView(buffer);
    const key = header.getUint32(0);
    // Preview frames have a separate lifetime from the ordered image LRU.
    if (key >= 0x80000000) {
      const preview = previews.get(key - 0x80000000);
      if (!preview) return;
      if (
        preview.revision !== header.getUint32(4) ||
        buffer.byteLength < headerSize + 12 ||
        header.getUint32(headerSize) !== 0x52494646 ||
        header.getUint32(headerSize + 8) !== 0x57454250
      )
        return;
      return paintPreview(
        preview,
        new Blob([buffer.slice(headerSize)], { type: "image/webp" }),
      );
    }
    const hash = new Uint8Array(buffer, 8, 32).join(".");
    let blob = images.get(hash);
    if (!blob && buffer.byteLength > headerSize) {
      const bytes = new Uint8Array(buffer, headerSize);
      if (
        bytes.length < 12 ||
        header.getUint32(headerSize) !== 0x52494646 ||
        header.getUint32(headerSize + 8) !== 0x57454250
      )
        return;
      blob = new Blob([bytes], { type: "image/webp" });
      images.put(hash, bytes.length, blob);
    }
    // Even stale responses must update the ordered cache above.
    const img = nodes.get(key);
    if (
      !blob ||
      img?.localName !== "img" ||
      revisions.get(key) !== header.getUint32(4)
    )
      return;
    release(key);
    const url = URL.createObjectURL(blob);
    urls.set(key, url);
    img.src = url;
  }
  const marker = "data-mirror-hover";
  const highlight = "mirror-remote-selection";
  let hovered = new Set(),
    latestHover,
    latestRange;
  // Only predict visual feedback. The isolated frame cannot receive
  // clicks or execute page code. Remote offsets always win after a gesture.
  let pointer, hoverFrame, localHover, lastLeaf;
  const scrolling = new Map();
  function hit({ x, y }) {
    return doc.elementFromPoint(x * frame.clientWidth, y * frame.clientHeight);
  }
  function paintHover() {
    const current = new Set();
    const hover = localHover ?? latestHover;
    if (hover) {
      for (const key of hover.path) {
        const el = nodes.get(key);
        if (el) current.add(el);
      }
    }
    for (const el of hovered) if (!current.has(el)) el.removeAttribute(marker);
    for (const el of current) if (!hovered.has(el)) el.setAttribute(marker, "");
    hovered = current;
    const cursor = hover?.cursor;
    surface.style.cursor = /^[a-z-]+$/.test(cursor) ? cursor : "";
  }
  function hover(point) {
    pointer = point;
    if (hoverFrame) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      const leaf = pointer && hit(pointer);
      if (leaf && leaf === lastLeaf) return;
      lastLeaf = leaf;
      const path = [];
      for (let el = leaf; el; el = el.parentElement)
        if (nodeKeys.has(el)) path.push(nodeKeys.get(el));
      localHover = {
        path,
        cursor: leaf ? view.getComputedStyle(leaf).cursor : "",
      };
      paintHover();
    });
  }
  function settle(el) {
    const pending = scrolling.get(el);
    if (!pending) return;
    clearTimeout(pending.timer);
    scrolling.delete(el);
    if (el.isConnected) el.scrollTo(pending.x, pending.y);
  }
  function resetPointer() {
    cancelAnimationFrame(hoverFrame);
    hoverFrame = 0;
    pointer = lastLeaf = localHover = null;
    for (const el of scrolling.keys()) settle(el);
    paintHover();
  }
  function scroll(point, dx, dy, latency) {
    if (point.modifiers || previews.size || !dy || Math.abs(dx) > Math.abs(dy))
      return;
    for (let el = hit(point); el; el = el.parentElement) {
      if (el.scrollHeight <= el.clientHeight || !el.clientHeight) continue;
      if (
        el !== doc.scrollingElement &&
        !/^(scroll|auto|overlay)$/.test(view.getComputedStyle(el).overflowY)
      )
        continue;
      const state = scrolling.get(el) ?? { x: el.scrollLeft, y: el.scrollTop };
      clearTimeout(state.timer);
      state.timer = setTimeout(
        () => settle(el),
        Math.min(800, Math.max(130, latency + 85)),
      );
      scrolling.set(el, state);
      el.scrollBy(dx, dy);
      hover(point);
      return;
    }
  }
  function paintSelection() {
    // A Custom Highlight never focuses the iframe or overwrites local selection.
    const registry = view.CSS.highlights;
    if (!registry) return;
    registry.delete(highlight);
    if (!latestRange) return;
    const [[start, from], [end, to]] = latestRange;
    const a = nodes.get(start),
      b = nodes.get(end);
    if (!a || !b) return;
    const length = (n) => (n.nodeType === 3 ? n.length : n.childNodes.length);
    if (from > length(a) || to > length(b)) return;
    const range = doc.createRange();
    range.setStart(a, from);
    range.setEnd(b, to);
    registry.set(highlight, new view.Highlight(range));
  }
  const block = (e) => e.preventDefault();
  const blocked = [
    "click",
    "submit",
    "beforeinput",
    "drop",
    "dragstart",
    "wheel",
    "auxclick",
  ];
  const guards = new AbortController();
  for (const event of blocked)
    doc.addEventListener(event, block, {
      capture: true,
      passive: false,
      signal: guards.signal,
    });
  const svg = "http://www.w3.org/2000/svg";
  function attributes(el, list) {
    const names = new Set(list.map(([name]) => name));
    if (el.localName === "img") names.add("src");
    for (const a of [...el.attributes])
      if (a.name !== marker && !names.has(a.name)) el.removeAttribute(a.name);
    for (const [key, value] of list) {
      if (/^(on|src|action|formaction|autofocus|ping)/i.test(key)) continue;
      if (/href$/i.test(key) && !value.startsWith("#")) continue;
      if (el.getAttribute(key) !== value) {
        try {
          el.setAttribute(key, value);
        } catch {
          continue;
        }
      }
      if (key === "value" && ["textarea", "input"].includes(el.localName))
        el.value = value;
    }
    if (el.localName === "input") {
      el.checked = names.has("checked");
      if (el.type === "password") el.value = "";
    }
  }
  // Change selectors only. @media (hover:hover) describes the device.
  function mirrorHoverRules(rules) {
    for (const rule of rules) {
      if (
        rule instanceof view.CSSStyleRule &&
        rule.selectorText.includes(":hover")
      ) {
        rule.selectorText = rule.selectorText.replace(
          /"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*'|\\.|:hover(?![\w-])/g,
          (part) => (part === ":hover" ? "[" + marker + "]" : part),
        );
      }
      if (rule.cssRules?.length) mirrorHoverRules(rule.cssRules);
    }
  }
  function apply(p) {
    if (p.html) attributes(doc.documentElement, p.html);
    if (p.css != null) {
      style.textContent =
        p.css +
        "\n*{scroll-behavior:auto!important;transition:none!important}" +
        "\n::highlight(" +
        highlight +
        "){background-color:rgba(68,135,255,.35)}";
      mirrorHoverRules(style.sheet.cssRules);
    }
    const orphaned = new Set();
    for (const [key, tag, attrs, children, isSvg] of p.rows) {
      let n = nodes.get(key);
      if (!n) {
        if (tag === "#") n = doc.createTextNode("");
        else if (key === p.root) n = doc.body;
        else if (
          /^(script|style|iframe|object|embed|meta|base|link|frame|foreignobject)$/i.test(
            tag,
          )
        )
          continue;
        else n = isSvg ? doc.createElementNS(svg, tag) : doc.createElement(tag);
        nodes.set(key, n);
        nodeKeys.set(n, key);
      }
      if (tag === "#") {
        if (n.data !== attrs) n.data = attrs;
        continue;
      }
      attributes(n, attrs);
      const next = children.map((k) => nodes.get(k)).filter(Boolean);
      let i = 0;
      while (i < next.length && n.childNodes[i] === next[i]) i++;
      // Remove stale siblings first. Re-inserting the surviving subtree can
      // reset nested scroll positions and restart CSS animations.
      if (i < n.childNodes.length) {
        const keep = new Set(next);
        for (let j = n.childNodes.length - 1; j >= i; j--) {
          const child = n.childNodes[j];
          if (keep.has(child)) continue;
          orphaned.add(child);
          child.remove();
        }
      }
      for (; i < next.length; i++) {
        const child = next[i];
        const before = n.childNodes[i] ?? null;
        if (before === child) continue;
        if (n.moveBefore && child.parentNode === n) n.moveBefore(child, before);
        else n.insertBefore(child, before);
      }
    }
    // Wait until all rows have been applied: a moved subtree may have
    // been reattached by a later row in the same patch.
    for (const root of orphaned) {
      if (root.isConnected) continue;
      discard(root);
      const walk = doc.createTreeWalker(root);
      while (walk.nextNode()) discard(walk.currentNode);
    }
    if (p.previews) placePreviews(p);
    for (const [key, revision] of p.images || []) {
      release(key);
      if (nodes.has(key)) revisions.set(key, revision);
    }
    // A display:none iframe has no scroll range. Lay it out before restoring
    // the snapshot, since later packets only report changed offsets.
    if (p.root) surface.hidden = frame.hidden = false;
    for (const [key, x, y] of p.offsets) {
      const el = nodes.get(key);
      const pending = scrolling.get(el);
      if (pending) {
        pending.x = x;
        pending.y = y;
      } else el?.scrollTo(x, y);
    }
    if (pointer && (p.rows.length || p.offsets.length)) {
      lastLeaf = null;
      hover(pointer);
    }
    if (p.hover) latestHover = p.hover;
    latestRange = p.selection;
    if (p.hover || orphaned.size) paintHover();
    paintSelection();
    paintField(p);
  }
  return {
    apply,
    selectable(point) {
      const el = hit(point);
      if (
        !el ||
        el.closest(
          'button,a[href],select,[role="button"],[inert],:disabled,input[type=password]',
        )
      )
        return false;
      if (el.matches("input,textarea")) return el.selectionStart !== null;
      if (el.isContentEditable) return true;
      if (view.getComputedStyle(el).userSelect === "none") return false;
      const x = point.x * frame.clientWidth,
        y = point.y * frame.clientHeight;
      const pos = doc.caretPositionFromPoint?.(x, y);
      const node =
        pos?.offsetNode ?? doc.caretRangeFromPoint?.(x, y)?.startContainer;
      if (node?.nodeType !== 3 || !el.contains(node)) return false;
      const range = doc.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].some(
        (r) => r.left <= x && x <= r.right && r.top <= y && y <= r.bottom,
      );
    },
    editor(point) {
      const el = editorAt(hit(point));
      if (!el || el.inputMode === "none") return null;
      const mode =
        el.type === "number"
          ? "decimal"
          : /^(email|tel|url|search)$/.test(el.type)
            ? el.type
            : "text";
      return { id: nodeKeys.get(el), mode: el.inputMode || mode };
    },
    focusedEditor(id) {
      const el = editorAt(nodes.get(id));
      return el && nodeKeys.get(el);
    },
    hover,
    scroll,
    resetPointer,
    image,
    clear() {
      resetPointer();
      latestRange = latestHover = null;
      paintHover();
      paintSelection();
      caret.hidden = true;
      marks.remove();
      guards.abort();
      for (const key of urls.keys()) release(key);
      clearPreviews();
      images.clear();
      revisions.clear();
      doc.body.replaceChildren();
      attributes(doc.documentElement, []);
      attributes(doc.body, []);
      doc.head.replaceChildren();
      nodes.clear();
    },
  };
}
