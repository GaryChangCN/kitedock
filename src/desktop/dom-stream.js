import { workbench, workbenchFonts } from "./vscode.js";
import { allowedEdit, shortcut } from "../../public/editing.js";
import { gzipSync } from "node:zlib";
import { setTimeout as wait } from "node:timers/promises";
import { createHash } from "node:crypto";
import { headerSize, imageCache, maxBytes } from "../../public/images.js";

// Executed only in a dedicated CDP isolated world. No page JS, event handlers
// or executable HTML cross the connection. The client never supplies code.
export function observeDocument(limit) {
  const ids = new WeakMap();
  let serial = 0;
  const skip =
    /^(script|style|noscript|template|link|meta|base|audio|video|source|track|foreignobject|animate.*|set)$/i;
  const previewNodes = new Set();
  const previewStyles = new WeakMap();
  const previewTag = /^(iframe|object|embed|webview|canvas)$/i;
  const included = (n) =>
    n.nodeType === 3 || (n.nodeType === 1 && !skip.test(n.localName));
  const id = (n) => {
    if (!ids.has(n)) ids.set(n, ++serial);
    return ids.get(n);
  };
  const dirty = new Set(),
    scrolled = new Set();
  // One outstanding read sleeps in the isolated world until the first
  // change. A bounded wait also checks geometry-only layout changes.
  let pendingRead;
  const notify = () => pendingRead?.(true);
  window.addEventListener("resize", notify);
  const mark = (e) => {
    dirty.add(e.target);
    notify();
  };
  const sources = new WeakMap();
  const queue = new Map();
  let revision = 0;
  function imageChanged({ target }) {
    if (!(target instanceof HTMLImageElement)) return;
    sources.delete(target);
    dirty.add(target);
    notify();
  }
  document.addEventListener("load", imageChanged, true);
  document.addEventListener("error", imageChanged, true);
  function trackImage(img, key, packet) {
    const src = img.complete && img.naturalWidth ? img.currentSrc : "";
    if (sources.get(img) === src) return;
    sources.set(img, src);
    (packet.images ??= []).push([key, ++revision]);
    if (src) queue.set(img, { key, revision });
    else queue.delete(img);
  }
  // Always rasterize locally. Never forward original files, metadata, SVG
  // markup or URLs. The base64 conversion is confined to the local CDP hop.
  async function encode(source, width, height, edge = 2048) {
    const scale = Math.min(1, edge / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas
      .getContext("2d")
      .drawImage(source, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/webp", 0.9),
    );
    if (!blob || blob.type !== "image/webp") return;
    if (blob.size > limit) {
      if (edge > 1024) return encode(source, width, height, 1024);
      return;
    }
    const reader = new FileReader();
    return new Promise((resolve, reject) => {
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }
  async function takeImage() {
    for (const [img, job] of queue) {
      queue.delete(img);
      if (
        !img.isConnected ||
        ids.get(img) !== job.key ||
        !img.complete ||
        img.currentSrc !== sources.get(img)
      )
        continue;
      try {
        job.data = await encode(img, img.naturalWidth, img.naturalHeight);
      } catch (e) {
        if (e.name === "SecurityError" && img.currentSrc.length < 16384)
          job.url = img.currentSrc;
      }
      return job;
    }
    return null;
  }
  async function rasterize(content) {
    const raw = atob(content);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const bitmap = await createImageBitmap(new Blob([bytes]));
    try {
      return await encode(bitmap, bitmap.width, bitmap.height);
    } finally {
      bitmap.close();
    }
  }
  const scroll = (e) => {
    scrolled.add(e.target);
    notify();
  };
  document.addEventListener("scroll", scroll, true);
  document.addEventListener("input", mark, true);
  document.addEventListener("change", mark, true);
  // Moving the insertion point does not normally mutate the DOM.
  let selectionDirty = true,
    touchId = 0;
  const selectionChanged = (event) => {
    if (event?.type === "focusout") editRevision++;
    selectionDirty = true;
    notify();
  };
  const selectionEvents = ["selectionchange", "focusin", "focusout"];
  for (const event of selectionEvents)
    document.addEventListener(event, selectionChanged, true);

  // Pseudo-classes and a range selection can change without a DOM mutation.
  let hoverDirty = true;
  const hoverChanged = () => {
    hoverDirty = true;
    notify();
  };
  const hoverEvents = ["mouseover", "mouseout"];
  for (const event of hoverEvents)
    document.addEventListener(event, hoverChanged, true);

  function hovered() {
    const path = [];
    let leaf;
    for (const el of document.querySelectorAll(":hover")) {
      if (el === document.documentElement) path.push(0);
      else if (ids.has(el)) path.push(ids.get(el));
      leaf = el;
    }
    return { path, cursor: leaf ? getComputedStyle(leaf).cursor : "auto" };
  }

  function selectedRange() {
    const sel = document.getSelection();
    if (
      !sel?.rangeCount ||
      sel.isCollapsed ||
      document.activeElement?.matches("input, textarea")
    )
      return null;
    const r = sel.getRangeAt(0);
    if (!ids.has(r.startContainer) || !ids.has(r.endContainer)) return null;
    function boundary(node, offset) {
      // Child offsets must exclude scripts and other omitted nodes.
      if (node.nodeType === 1)
        offset = Array.from(node.childNodes)
          .slice(0, offset)
          .filter(included).length;
      return [ids.get(node), offset];
    }
    return [
      boundary(r.startContainer, r.startOffset),
      boundary(r.endContainer, r.endOffset),
    ];
  }

  let editRevision = 0,
    lastSignature,
    lastValue,
    edit,
    editResult;
  const formField = (el) =>
    el?.localName === "textarea" ||
    (el?.localName === "input" &&
      /^(text|search|tel|url|email|number|password)$/.test(el.type));
  // Re-check the live document, including a collapsed caret. The revision
  // must change even when two positions select the same number of characters.
  function editorState() {
    const el = document.activeElement;
    const field = formField(el);
    const rich = !!el?.isContentEditable;
    const monaco =
      el?.matches?.(".native-edit-context,textarea.inputarea") &&
      el.closest(".monaco-editor");
    const context = monaco && el.editContext;
    const terminal = field && el.classList?.contains("xterm-helper-textarea");
    const sensitive = field && el.type === "password";
    const sel = document.getSelection();
    const range = !field && sel?.rangeCount ? sel.getRangeAt(0) : null;
    const id = ids.get(el) ?? 0;
    const locked =
      !id ||
      !!el?.closest?.('[inert],[aria-disabled="true"],[aria-readonly="true"]');
    const inEditor = (n) =>
      el.contains(n) &&
      (n.nodeType === 1 ? n : n.parentElement)?.isContentEditable;
    const writable =
      !locked &&
      (field
        ? !el.readOnly && !el.matches(":disabled")
        : !!context ||
          (rich &&
            !!range &&
            !!inEditor(range.startContainer) &&
            !!inEditor(range.endContainer)));
    const state = {
      id,
      kind: monaco
        ? "monaco"
        : terminal
          ? "terminal"
          : field
            ? el.localName
            : rich
              ? "contenteditable"
              : "document",
      writable,
      protected: !!sensitive,
      selected: 0,
    };
    if (context) {
      state.selected = context.selectionEnd - context.selectionStart;
    } else if (field && !sensitive && el.selectionStart !== null) {
      state.start = el.selectionStart;
      state.end = el.selectionEnd;
      state.direction = el.selectionDirection;
      state.selected = state.end - state.start;
    } else if (range && !range.collapsed) {
      state.selected = range.toString().length;
    }
    // Monaco can clear EditContext between keystrokes. Its own cursor
    // still moves, even when the browser selection stays at (0, 0).
    const cursor = monaco && monaco.querySelector(".cursors-layer .cursor");
    const signature = JSON.stringify([
      state,
      context && [context.selectionStart, context.selectionEnd],
      cursor && [cursor.style.left, cursor.style.top],
      range && [
        ids.get(sel.anchorNode),
        sel.anchorOffset,
        ids.get(sel.focusNode),
        sel.focusOffset,
      ],
    ]);
    const value = field && !sensitive ? el.value : context?.text;
    if (signature !== lastSignature || value !== lastValue) {
      editRevision++;
      lastSignature = signature;
      lastValue = value;
    }
    state.revision = editRevision;
    if (state.start !== undefined) {
      state.scrollX = el.scrollLeft;
      state.scrollY = el.scrollTop;
    }
    return state;
  }
  // Only track events during an explicit request. Never read clipboardData.
  function editEvent(event) {
    if (event.type === "input") editRevision++;
    if (!edit || !event.isTrusted) return;
    if (event.type === "textupdate" && event.target === edit.context) {
      edit.changed = true;
      editRevision++;
      if (edit.op === "insert") edit.parts.push(event.text);
    } else if (event.type === "input" && event.target === edit.target) {
      edit.changed = true;
      // Chromium may split a single insertText at line breaks and send
      // a null data event for each paragraph boundary.
      if (edit.op === "insert" && event.inputType === "insertText")
        edit.parts.push(event.data ?? "\n");
    } else if (event.type === edit.op) edit.dispatched = true;
  }
  const editEvents = ["input", "paste", "cut", "copy"];
  for (const name of editEvents)
    document.addEventListener(name, editEvent, true);
  function beginEdit(op, revision, target) {
    const state = editorState();
    if (state.revision !== revision || state.id !== target) {
      if (formField(document.activeElement)) dirty.add(document.activeElement);
      return null;
    }
    edit = { op, target: document.activeElement, state, parts: [] };
    if (state.kind === "monaco" && edit.target.editContext) {
      edit.context = edit.target.editContext;
      edit.context.addEventListener("textupdate", editEvent);
    }
    if (op === "insert" && state.start !== undefined) edit.before = lastValue;
    return state;
  }
  function finishEdit(id, error, text) {
    const current = edit;
    edit?.context?.removeEventListener("textupdate", editEvent);
    edit = null;
    let status = error || "unconfirmed";
    if (!error && current) {
      const { op, changed, dispatched, target, parts } = current;
      if (op === "insert") {
        const { before, state } = current;
        const intact =
          before === undefined ||
          target.value ===
            before.slice(0, state.start) + text + before.slice(state.end);
        if (
          changed &&
          parts.join("") === text &&
          document.activeElement === target &&
          intact
        )
          status = "inserted";
      } else if (op === "selectAll") {
        if (editorState().selected) status = "selected";
      } else if (changed) status = "changed";
      else if (dispatched) status = "dispatched";
    }
    editResult = { id, status };
    selectionChanged();
  }

  function insertionPoint() {
    const editor = document.activeElement;
    const sel = document.getSelection();
    if (
      !editor?.isContentEditable ||
      !sel?.isCollapsed ||
      !sel.rangeCount ||
      !editor.contains(sel.focusNode)
    )
      return null;
    const range = sel.getRangeAt(0);
    const bounds = editor.getBoundingClientRect();
    const style = getComputedStyle(editor);
    let rect = range.getBoundingClientRect();
    // Empty paragraphs (including a trailing BR) may have a zero-size range.
    if (!rect.height) {
      const node = range.startContainer;
      const block = node.nodeType === 1 ? node : node.parentElement;
      const br = block.childNodes[range.startOffset];
      if (br?.nodeName === "BR") rect = br.getBoundingClientRect();
      if (!rect.height) {
        const box = block.getBoundingClientRect();
        const css = getComputedStyle(block);
        const height = parseFloat(css.fontSize);
        const lineHeight = parseFloat(css.lineHeight) || height;
        rect = {
          left: box.left + parseFloat(css.paddingLeft) + block.clientLeft,
          top:
            box.top +
            parseFloat(css.paddingTop) +
            block.clientTop +
            (lineHeight - height) / 2,
          height,
        };
      }
    }
    const top = Math.max(bounds.top, rect.top, 0);
    const bottom = Math.min(bounds.bottom, rect.top + rect.height, innerHeight);
    if (top >= bottom || rect.left < bounds.left || rect.left > bounds.right)
      return null;
    return {
      x: rect.left,
      y: top,
      height: bottom - top,
      color: style.caretColor === "auto" ? style.color : style.caretColor,
    };
  }
  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (
        document.activeElement?.isContentEditable &&
        document.activeElement.contains(r.target) &&
        r.type !== "attributes"
      )
        editRevision++;
      dirty.add(r.target);
      // Bound retained references if a busy app is left in the background.
      if (dirty.size > 4096) return close();
      // A virtual list can detach elements and reuse the same objects later.
      for (const n of r.removedNodes)
        if (!n.isConnected && ids.has(n)) {
          function forget(node) {
            previewNodes.delete(node);
            previewStyles.delete(node);
            ids.delete(node);
            sources.delete(node);
            queue.delete(node);
          }
          forget(n);
          const walk = document.createTreeWalker(
            n,
            NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
          );
          while (walk.nextNode()) forget(walk.currentNode);
        }
    }
    notify();
  });
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  const attrs = (el) => {
    const out = [];
    for (const a of el.attributes) {
      const key = a.name.toLowerCase(),
        value = a.value;
      if (key === "data-mirror-hover") continue;
      if (
        /^(on|src|nonce|integrity|action|formaction|ping|autofocus|poster|value|data-.*(?:token|secret|auth|key|url))/i.test(
          key,
        )
      )
        continue;
      if (key.endsWith("href") && !value.startsWith("#")) continue;
      if (key === "checked" && !el.checked) continue;
      if (value.length <= 32768) out.push([a.name, value]);
    }
    if (
      el.localName === "input" &&
      !/^(password|file|hidden)$/i.test(el.type)
    ) {
      out.push(["value", el.value]);
      if (el.checked && !el.hasAttribute("checked")) out.push(["checked", ""]);
    }
    if (el.localName === "textarea") out.push(["value", el.value]);
    return out;
  };
  const css = () => {
    const styles = [];
    for (const sheet of [
      ...document.styleSheets,
      ...document.adoptedStyleSheets,
    ]) {
      if (sheet.disabled) continue;
      try {
        // CSSOM can serialize a font:var(...) shorthand as empty longhands
        // after a font-family override. Preserve inline source for line metrics.
        const source =
          sheet.ownerNode?.localName === "style" && sheet.ownerNode.textContent;
        const text =
          source && source.trim()
            ? source
            : Array.from(sheet.cssRules, (r) => r.cssText).join("\n");
        styles.push(
          sheet.media?.mediaText
            ? "@media " + sheet.media.mediaText + "{" + text + "}"
            : text,
        );
      } catch {
        /* Cross-origin sheets are not fetched. */
      }
    }
    return styles.join("\n");
  };
  // Never load a frame, file, or plugin in the controller. Keep its layout
  // slot inert and describe only visible regions of the shared main window.
  function placeholder(el, key, rows) {
    // A sidebar can open, close or resize via its parent without mutating
    // the webview. Its inert replacement must still reserve the same space.
    const css = getComputedStyle(el);
    const style = [
      "width",
      "height",
      "display",
      "position",
      "top",
      "left",
      "right",
      "bottom",
      "margin",
      "flex",
      "vertical-align",
      "box-sizing",
      "visibility",
    ]
      .map((k) => k + ":" + css.getPropertyValue(k))
      .join(";");
    if (previewStyles.get(el) === style) return;
    previewStyles.set(el, style);
    rows.push([key, "div", [["style", style]], [], false]);
  }
  let lastRegions = "[]",
    nextCheck = 0,
    regionRevision = 0;
  function previewRegions(force, rows) {
    if (!force && performance.now() < nextCheck) return;
    nextCheck = performance.now() + 500;
    const regions = [];
    for (const el of previewNodes) {
      if (!el.isConnected || !ids.has(el)) continue;
      placeholder(el, ids.get(el), rows);
      if (
        regions.length >= 6 ||
        el.checkVisibility?.({
          checkOpacity: true,
          checkVisibilityCSS: true,
        }) === false
      )
        continue;
      let { left, top, right, bottom } = el.getBoundingClientRect();
      left = Math.max(0, Math.ceil(left));
      top = Math.max(0, Math.ceil(top));
      right = Math.min(innerWidth, Math.floor(right));
      bottom = Math.min(innerHeight, Math.floor(bottom));
      if (right - left < 48 || bottom - top < 36) continue;
      for (
        let parent = el.parentElement;
        parent;
        parent = parent.parentElement
      ) {
        const css = getComputedStyle(parent);
        if (css.overflowX === "visible" && css.overflowY === "visible")
          continue;
        const box = parent.getBoundingClientRect();
        if (css.overflowX !== "visible") {
          left = Math.max(left, Math.ceil(box.left));
          right = Math.min(right, Math.floor(box.right));
        }
        if (css.overflowY !== "visible") {
          top = Math.max(top, Math.ceil(box.top));
          bottom = Math.min(bottom, Math.floor(box.bottom));
        }
      }
      if (right - left < 48 || bottom - top < 36) continue;
      regions.push([
        ids.get(el),
        left,
        top,
        right - left,
        bottom - top,
        scrollX + left,
        scrollY + top,
        devicePixelRatio,
      ]);
    }
    const encoded = JSON.stringify(regions);
    if (lastRegions === encoded) return;
    lastRegions = encoded;
    return regions.map(([key, ...rect]) => [key, ++regionRevision, ...rect]);
  }
  let lastCSS;
  let first = true,
    w,
    h,
    resizeSince,
    expiry,
    closed = false;
  function close() {
    closed = true;
    pendingRead?.(false);
    window.removeEventListener("resize", notify);
    previewNodes.clear();
    queue.clear();
    document.removeEventListener("load", imageChanged, true);
    document.removeEventListener("error", imageChanged, true);
    observer.disconnect();
    document.removeEventListener("scroll", scroll, true);
    document.removeEventListener("input", mark, true);
    document.removeEventListener("change", mark, true);
    for (const name of editEvents)
      document.removeEventListener(name, editEvent, true);
    edit?.context?.removeEventListener("textupdate", editEvent);
    edit = null;
    for (const event of selectionEvents)
      document.removeEventListener(event, selectionChanged, true);
    for (const event of hoverEvents)
      document.removeEventListener(event, hoverChanged, true);
    clearTimeout(expiry);
  }
  return {
    close,
    beginEdit,
    finishEdit,
    takeImage,
    rasterize,
    confirmTouch(id) {
      touchId = id;
      selectionChanged();
    },
    pause() {
      pendingRead?.(false);
      clearTimeout(expiry);
      expiry = setTimeout(close, 120000);
    },
    read(resuming, wait = 0) {
      if (resuming) selectionDirty = hoverDirty = true;
      if (closed || !document.body || (!first && !ids.has(document.body)))
        throw Error("Refresh document");
      clearTimeout(expiry);
      expiry = setTimeout(close, 30000);
      // A clipped screenshot can briefly resize the renderer to the clip.
      // Leave mutations queued until the viewport recovers or a real resize
      // persists. In particular, don't retire previews based on a 1x1 layout.
      if (
        !first &&
        !resuming &&
        lastRegions !== "[]" &&
        (innerWidth !== w || innerHeight !== h)
      ) {
        resizeSince ??= performance.now();
        if (
          (innerWidth === 1 && innerHeight === 1) ||
          performance.now() - resizeSince < 120
        )
          return null;
      }
      resizeSince = undefined;
      // Scripted .value changes need not emit input/change events.
      const field = document.activeElement;
      if (
        formField(field) &&
        field.type !== "password" &&
        field.value !== lastValue
      )
        dirty.add(field);
      const geometryChanged =
        first ||
        dirty.size ||
        scrolled.size ||
        innerWidth !== w ||
        innerHeight !== h;
      const rows = [];
      const regions = geometryChanged
        ? undefined
        : previewRegions(resuming, rows);
      if (
        regions === undefined &&
        !rows.length &&
        !first &&
        !selectionDirty &&
        !hoverDirty &&
        !dirty.size &&
        !scrolled.size &&
        w === innerWidth &&
        h === innerHeight
      ) {
        if (!wait) return null;
        return new Promise((resolve) => {
          const timeout = setTimeout(() => pendingRead?.(true), wait);
          pendingRead = (changed) => {
            pendingRead = null;
            clearTimeout(timeout);
            resolve(changed);
          };
        }).then((changed) => (changed && !closed ? this.read(false) : null));
      }
      w = innerWidth;
      h = innerHeight;
      const sent = new Set(),
        offsets = [];
      const packet = { type: "dom", width: w, height: h, rows, offsets };
      packet.caret = insertionPoint();
      const visit = (n) => {
        const key = id(n);
        if (sent.has(key)) return key;
        sent.add(key);
        if (n.nodeType === 3) rows.push([key, "#", n.data]);
        else {
          if (previewTag.test(n.localName)) {
            previewNodes.add(n);
            placeholder(n, key, rows);
            return key;
          }
          if (n instanceof HTMLImageElement) trackImage(n, key, packet);
          const children = [];
          for (const c of n.childNodes)
            if (included(c)) children.push(ids.has(c) ? id(c) : visit(c));
          rows.push([
            key,
            n.localName,
            attrs(n),
            children,
            n.namespaceURI === "http://www.w3.org/2000/svg",
          ]);
          if (n.scrollTop || n.scrollLeft) scrolled.add(n);
        }
        return key;
      };
      if (first || [...dirty].some((n) => document.head.contains(n))) {
        const nextCSS = css();
        if (nextCSS !== lastCSS) packet.css = lastCSS = nextCSS;
      }
      if (first || dirty.has(document.documentElement))
        packet.html = attrs(document.documentElement);
      if (first) packet.root = visit(document.body);
      else
        for (const n of dirty)
          if (ids.has(n) && document.body.contains(n)) visit(n);
      // The mirror reserves key 0 for <html>. The body traversal only
      // assigns IDs to descendants, while viewport scrolls target Document.
      if (first || resuming || scrolled.has(document))
        offsets.push([0, window.scrollX, window.scrollY]);
      for (const n of scrolled)
        if (ids.has(n) && n.isConnected)
          offsets.push([id(n), n.scrollLeft, n.scrollTop]);
      const previews = geometryChanged ? previewRegions(true, rows) : regions;
      if (previews) packet.previews = previews;
      // Resolve references only after new nodes have received IDs.
      if (first) packet.canConfirmTouch = true;
      if (first || selectionDirty || resuming) {
        if (touchId) packet.touchId = touchId;
        packet.focused = ids.get(document.activeElement) ?? 0;
      }
      selectionDirty = false;
      packet.selection = selectedRange();
      packet.editor = editorState();
      if (editResult) {
        packet.editResult = editResult;
        editResult = null;
      }
      if (hoverDirty || first || dirty.size || scrolled.size)
        packet.hover = hovered();
      hoverDirty = false;
      dirty.clear();
      scrolled.clear();
      first = false;
      return packet;
    },
  };
}

export function encodePatch(packet, modern) {
  const json = JSON.stringify(packet);
  if (!modern || json.length < 4096) return json;
  const size = Buffer.byteLength(json);
  if (size > 16 * 1024 * 1024) return json;
  const bytes = gzipSync(json, { level: 1 });
  if (bytes.length + 5 >= size) return json;
  return Buffer.concat([Buffer.from([0, 0, 0, 0, 1]), bytes]);
}

// Pull at most one patch at a time, with backpressure. No observer continues
// streaming after a disconnect or switching apps.
export function domStream(cdp, client, onSize, modern = false) {
  const suspended = new Set();
  function unblock() {
    for (const resume of suspended) resume();
    suspended.clear();
  }
  // Reserve node ID zero for transport messages. Each producer waits for
  // its own chunks; urgent DOM patches may pass between them.
  async function sendImage(bytes, kind) {
    const chunk = 48 * 1024;
    if (!modern || bytes.length <= chunk) return client.send(bytes);
    for (let start = 0; start < bytes.length; start += chunk) {
      while (!stopped && (paused || client.bufferedAmount > 128 * 1024)) {
        if (paused) await new Promise((resolve) => suspended.add(resolve));
        else await wait(10);
      }
      if (stopped) return;
      const header = Buffer.alloc(5);
      header[4] = kind + Number(start + chunk >= bytes.length);
      client.send(
        Buffer.concat([header, bytes.subarray(start, start + chunk)]),
      );
      if (start + chunk < bytes.length) await wait(4);
    }
  }
  let seq = -1,
    objectId,
    frameId,
    iconCSS = "",
    timer,
    stopped = false,
    paused = false,
    reading = false,
    resume = 0,
    idleTimer;
  const active = () => !paused && !stopped;
  const pending = new Map();
  function rpc(method, params) {
    return new Promise((resolve, reject) => {
      const id = --seq;
      const deadline = setTimeout(() => {
        pending.delete(id);
        reject(Error("Timeout"));
      }, 8000);
      pending.set(id, { resolve, reject, deadline });
      cdp.send(JSON.stringify({ id, method, params }));
    });
  }
  function receive(raw) {
    const { id, result, error } = JSON.parse(raw);
    const task = pending.get(id);
    if (!task) return;
    clearTimeout(task.deadline);
    pending.delete(id);
    if (error || result?.exceptionDetails)
      task.reject(Error("DOM capture unavailable"));
    else task.resolve(result);
  }
  cdp.on("message", receive);
  const invoke = (method, ...args) =>
    rpc("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: method,
      arguments: args.map((value) => ({ value })),
      awaitPromise: true,
      returnByValue: true,
    });
  const cache = imageCache();
  let enabled = false,
    queued = false,
    busy = false,
    pageEnabled = false;
  function enableImages(raw, binary) {
    if (binary || raw.length > 128) return;
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message?.type === "images" && message.version === 1) {
      enabled = true;
      previewEnabled = message.previews === 1;
      if (active()) {
        pump();
        capturePreview();
      }
      client.off("message", enableImages);
    }
  }
  client.on("message", enableImages);
  let editing = false,
    generation = 0,
    lastEdit = 0;
  // Input and DOM capture use separate CDP id spaces. Only allow known
  // operations, never a viewer-provided CDP method, function or command.
  async function performEdit({ id, op, target, revision, text }) {
    const keys = shortcut(op);
    if (
      !modern ||
      !active() ||
      !objectId ||
      editing ||
      !Number.isSafeInteger(id) ||
      id <= lastEdit ||
      !Number.isSafeInteger(target) ||
      target < 0 ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      (!keys &&
        !(
          op === "insert" &&
          typeof text === "string" &&
          text.length &&
          text.length <= 32768
        ))
    )
      return;
    lastEdit = id;
    editing = true;
    const epoch = generation;
    let error = "stale";
    try {
      const { result } = await invoke(
        "function(op,revision,target){return this.beginEdit(op,revision,target)}",
        op,
        revision,
        target,
      );
      if (active() && epoch === generation && allowedEdit(result.value, op)) {
        error = "unconfirmed";
        if (op === "insert") await rpc("Input.insertText", { text });
        else {
          const key = {
            key: keys.key,
            code: keys.code,
            modifiers: keys.modifiers,
            windowsVirtualKeyCode: keys.vk,
          };
          const down = rpc("Input.dispatchKeyEvent", {
            ...key,
            type: "keyDown",
            commands: [op],
          });
          const up = rpc("Input.dispatchKeyEvent", { ...key, type: "keyUp" });
          await Promise.all([down, up]);
        }
        error = "";
      }
    } catch {
      error = "unconfirmed";
    } finally {
      if (!stopped) {
        try {
          await invoke(
            "function(id,error,text){this.finishEdit(id,error,text)}",
            id,
            error,
            op === "insert" ? text : "",
          );
        } catch {
          // No receipt means the viewer retains its draft. Never retry an edit.
        }
      }
      editing = false;
    }
  }

  function pause() {
    generation++;
    if (paused || stopped || !objectId) return;
    paused = true;
    clearTimeout(timer);
    clearTimeout(previewTimer);
    idleTimer = setTimeout(() => client.close(4008, "Idle"), 90000);
    invoke("function(){this.pause()}").catch(() => {
      if (!stopped) client.close(4012, "DOM interrupted");
    });
  }
  function wake(serial) {
    if (!paused || stopped) return;
    paused = false;
    unblock();
    clearTimeout(idleTimer);
    resume = serial;
    nextCapture = 0;
    stableFrames = 0;
    if (!reading) tick();
  }
  async function cachedResource(url) {
    // Cross-origin <img> can taint a canvas. Only consult Chromium's loaded
    // image resources for this frame. Never fetch a URL on behalf of a peer.
    if (!pageEnabled) {
      await rpc("Page.enable", {});
      if (stopped) return;
      pageEnabled = true;
    }
    const { frameTree } = await rpc("Page.getResourceTree", {});
    const resource = frameTree.resources.find(
      (r) => r.type === "Image" && r.url === url && !r.failed && !r.canceled,
    );
    const maxSource = 8 * 1024 * 1024;
    if (
      stopped ||
      frameTree.frame.id !== frameId ||
      !resource ||
      !(resource.contentSize > 0 && resource.contentSize <= maxSource)
    )
      return;
    const { content, base64Encoded } = await rpc("Page.getResourceContent", {
      frameId,
      url,
    });
    if (
      stopped ||
      !base64Encoded ||
      content.length > Math.ceil(maxSource / 3) * 4
    )
      return;
    return (
      await invoke("function(data){return this.rasterize(data)}", content)
    ).result.value;
  }
  // Drain independently of DOM reads. A slow image must not block typing.
  let deferred, pendingPatch;
  let previewEnabled = false,
    regions = [],
    capturing = false,
    nextCapture = 0,
    lastCapture = 0,
    cursor = 0,
    stableFrames = 0,
    previewTimer;
  function schedulePreview(ms) {
    clearTimeout(previewTimer);
    if (!active() || !previewEnabled || !regions.length) return;
    previewTimer = setTimeout(capturePreview, ms);
  }
  let interactiveUntil = 0;
  function interact() {
    interactiveUntil = Date.now() + 180;
    if (
      !active() ||
      !previewEnabled ||
      !regions.length ||
      stableFrames < 2 * regions.length
    )
      return;
    // Wake a backed-off preview without making key repeats capture faster
    // than an active preview, or postponing an already scheduled capture.
    const now = Date.now();
    const earlier = Math.max(lastCapture + 300, now + 80);
    if (earlier >= nextCapture) return;
    stableFrames = 0;
    nextCapture = earlier;
    schedulePreview(earlier - now);
  }
  // Clip coordinates are computed on the host, never supplied by the viewer.
  async function capturePreview() {
    if (!previewEnabled || !active() || capturing || !regions.length) return;
    const remaining = nextCapture - Date.now();
    if (remaining > 0 || client.bufferedAmount >= 512 * 1024) {
      schedulePreview(Math.max(remaining, 100));
      return;
    }
    const region = regions[cursor++ % regions.length];
    const { key, revision, clip } = region;
    capturing = true;
    lastCapture = Date.now();
    nextCapture = lastCapture + 300;
    try {
      const { data } = await rpc("Page.captureScreenshot", {
        format: "webp",
        quality: 87,
        clip,
        fromSurface: true,
        // Regions are already clipped to the viewport. Full-document
        // capture temporarily emulates a 1x1 viewport in Chromium.
        captureBeyondViewport: false,
      });
      if (
        !active() ||
        !regions.includes(region) ||
        client.bufferedAmount >= 512 * 1024 ||
        !data ||
        data.length > Math.ceil(maxBytes / 3) * 4
      )
        return;
      const body = Buffer.from(data, "base64");
      if (!body.length || body.length > maxBytes) return;
      const hash = createHash("sha256").update(body).digest();
      if (region.hash?.equals(hash)) {
        stableFrames++;
        const rounds = Math.floor(stableFrames / regions.length);
        if (rounds >= 2)
          nextCapture =
            Date.now() +
            Math.max(
              300,
              Math.min(
                1800 / regions.length,
                300 * 2 ** Math.min(3, rounds - 1),
              ),
            );
        return;
      }
      stableFrames = 0;
      region.hash = hash;
      const header = Buffer.alloc(headerSize);
      header.writeUInt32BE(key + 0x80000000);
      header.writeUInt32BE(revision, 4);
      hash.copy(header, 8);
      await sendImage(Buffer.concat([header, body]), 4);
    } catch {
      // An unsupported or closing preview must not break the main DOM stream.
    } finally {
      capturing = false;
      schedulePreview(Math.max(0, nextCapture - Date.now()));
    }
  }
  async function pump() {
    if (busy || !enabled || !queued) return;
    busy = true;
    try {
      while (active() && client.bufferedAmount < 512 * 1024) {
        queued = false;
        const job =
          deferred ??
          (await invoke("function(){return this.takeImage()}")).result.value;
        deferred = null;
        if (stopped || !job) break;
        queued = true;
        if (paused) {
          deferred = job;
          break;
        }
        const data = job.url ? await cachedResource(job.url) : job.data;
        if (paused && data) {
          deferred = { key: job.key, revision: job.revision, data };
          break;
        }
        if (stopped || !data) continue;
        const body = Buffer.from(data, "base64");
        if (!body.length || body.length > maxBytes) continue;
        const header = Buffer.alloc(headerSize);
        header.writeUInt32BE(job.key);
        header.writeUInt32BE(job.revision, 4);
        const hash = createHash("sha256").update(body).digest();
        hash.copy(header, 8);
        const key = hash.toString("hex");
        if (cache.get(key)) client.send(header);
        else {
          cache.put(key, body.length, true);
          await sendImage(Buffer.concat([header, body]), 2);
        }
      }
    } catch {
      // A resource can disappear between load and capture. Skip it.
    } finally {
      busy = false;
    }
  }
  function deliver(packet) {
    if (packet.previews) {
      regions = [];
      for (const [
        key,
        revision,
        left,
        top,
        width,
        height,
        x,
        y,
        dpr = 1,
      ] of packet.previews) {
        if (
          ![left, top, width, height, x, y].every(Number.isFinite) ||
          width < 1 ||
          height < 1 ||
          left < 0 ||
          top < 0 ||
          left + width > packet.width ||
          top + height > packet.height
        )
          continue;
        regions.push({
          key,
          revision,
          clip: {
            x,
            y,
            width,
            height,
            scale: Math.min(
              1,
              2048 / (Math.max(1, dpr) * Math.max(width, height)),
            ),
          },
        });
      }
      packet.previews = packet.previews.map((rect) => rect.slice(0, 6));
      nextCapture = cursor = stableFrames = 0;
      clearTimeout(previewTimer);
    }
    onSize(packet.width, packet.height);
    client.send(encodePatch(packet, modern));
    if (packet.images) queued = true;
  }
  let consecutive = 0;
  async function tick() {
    if (reading || !active()) return;
    reading = true;
    try {
      if (client.bufferedAmount < 512 * 1024) {
        // A CDP read may have completed after pause. Apply it before the
        // accumulated changes, otherwise later rows could reference missing IDs.
        if (pendingPatch) {
          deliver(pendingPatch);
          pendingPatch = null;
        }
        const serial = resume;
        resume = 0;
        const started = Date.now();
        const { result } = await invoke(
          "function(force,wait){return this.read(force,wait)}",
          !!serial,
          650,
        );
        if (stopped) return;
        // Keep isolated edits responsive but coalesce sustained streams.
        consecutive =
          result.value && Date.now() - started < 15 ? consecutive + 1 : 0;
        if (result.value) {
          const packet = result.value;
          if (packet.css && iconCSS) packet.css += "\n" + iconCSS;
          if (packet.root) {
            packet.canPause = true;
            if (modern)
              packet.canResize =
                packet.canEdit =
                packet.canZoom =
                packet.canClipboard =
                  true;
          }
          if (serial) packet.resumed = serial;
          if (paused) pendingPatch = packet;
          else deliver(packet);
        }
        if (active()) {
          pump();
          if (result.value?.previews || serial) capturePreview();
        }
      }
      if (active())
        timer = setTimeout(
          tick,
          client.bufferedAmount >= 512 * 1024
            ? 65
            : resume
              ? 0
              : Date.now() < interactiveUntil
                ? 16
                : consecutive > 6
                  ? 55
                  : 32,
        );
    } catch {
      if (!stopped) client.close(4012, "DOM interrupted");
    } finally {
      reading = false;
    }
  }
  async function start() {
    try {
      const { frameTree } = await rpc("Page.getFrameTree", {});
      if (stopped) return;
      frameId = frameTree.frame.id;
      const { executionContextId } = await rpc("Page.createIsolatedWorld", {
        frameId,
        worldName: "MirrorDOM",
      });
      if (stopped) return;
      const { result } = await rpc("Runtime.evaluate", {
        contextId: executionContextId,
        expression: "(" + observeDocument.toString() + ")(" + maxBytes + ")",
      });
      if (workbench.test(frameTree.frame.url)) {
        const fonts = await rpc("Runtime.evaluate", {
          contextId: executionContextId,
          expression: "(" + workbenchFonts.toString() + ")()",
          awaitPromise: true,
          returnByValue: true,
        }).catch(() => null);
        iconCSS = fonts?.result?.value ?? "";
      }
      objectId = result.objectId;
      if (!objectId) throw Error("Missing document");
      tick();
    } catch {
      if (!stopped) client.close(4012, "DOM unavailable");
    }
  }
  start();
  function stop() {
    stopped = true;
    unblock();
    clearTimeout(idleTimer);
    clearTimeout(timer);
    clearTimeout(previewTimer);
    client.off("message", enableImages);
    cache.clear();
    cdp.off("message", receive);
    if (cdp.readyState === 1 && objectId)
      cdp.send(
        JSON.stringify({
          id: --seq,
          method: "Runtime.callFunctionOn",
          params: { objectId, functionDeclaration: "function(){this.close()}" },
        }),
      );
    for (const task of pending.values()) {
      clearTimeout(task.deadline);
      task.reject(Error("Closed"));
    }
    pending.clear();
  }
  function confirmTouch(id) {
    if (!active() || !objectId) return;
    invoke("function(id){this.confirmTouch(id)}", id).catch(() => {
      if (active()) client.close(4012, "DOM interrupted");
    });
  }
  return {
    pause,
    wake,
    stop,
    interact,
    confirmTouch,
    performEdit,
    cancelEdit() {
      generation++;
    },
  };
}
