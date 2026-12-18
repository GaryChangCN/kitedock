// Executed only in a dedicated CDP isolated world. No page JS, event handlers
// or executable HTML cross the connection. The client never supplies code.
function observeDocument() {
  const ids = new WeakMap();
  let serial = 0;
  const skip =
    /^(script|style|noscript|template|link|meta|base|iframe|object|embed|audio|video|source|track|foreignobject|animate.*|set)$/i;
  const included = (n) =>
    n.nodeType === 3 || (n.nodeType === 1 && !skip.test(n.localName));
  const id = (n) => {
    if (!ids.has(n)) ids.set(n, ++serial);
    return ids.get(n);
  };
  const dirty = new Set(),
    scrolled = new Set();
  const mark = (e) => dirty.add(e.target);
  const scroll = (e) =>
    scrolled.add(e.target === document ? document.documentElement : e.target);
  document.addEventListener("scroll", scroll, true);
  document.addEventListener("input", mark, true);
  document.addEventListener("change", mark, true);
  // Moving the insertion point does not normally mutate the DOM.
  let selectionDirty = true;
  const selectionChanged = () => {
    selectionDirty = true;
  };
  const selectionEvents = ["selectionchange", "focusin", "focusout"];
  for (const event of selectionEvents)
    document.addEventListener(event, selectionChanged, true);

  // Pseudo-classes and a range selection can change without a DOM mutation.
  let hoverDirty = true;
  const hoverChanged = () => {
    hoverDirty = true;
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
      dirty.add(r.target);
      // A virtual list can detach elements and reuse the same objects later.
      for (const n of r.removedNodes)
        if (!n.isConnected && ids.has(n)) {
          ids.delete(n);
          const walk = document.createTreeWalker(
            n,
            NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
          );
          while (walk.nextNode()) ids.delete(walk.currentNode);
        }
    }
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
  let first = true,
    w,
    h,
    expiry,
    closed = false;
  function close() {
    closed = true;
    observer.disconnect();
    document.removeEventListener("scroll", scroll, true);
    document.removeEventListener("input", mark, true);
    document.removeEventListener("change", mark, true);
    for (const event of selectionEvents)
      document.removeEventListener(event, selectionChanged, true);
    for (const event of hoverEvents)
      document.removeEventListener(event, hoverChanged, true);
    clearTimeout(expiry);
  }
  return {
    close,
    read() {
      if (closed || !document.body) throw Error("Refresh document");
      clearTimeout(expiry);
      expiry = setTimeout(close, 30000);
      if (
        !first &&
        !selectionDirty &&
        !hoverDirty &&
        !dirty.size &&
        !scrolled.size &&
        w === innerWidth &&
        h === innerHeight
      )
        return null;
      w = innerWidth;
      h = innerHeight;
      const rows = [],
        sent = new Set(),
        offsets = [];
      const packet = { type: "dom", width: w, height: h, rows, offsets };
      packet.caret = insertionPoint();
      selectionDirty = false;
      const visit = (n) => {
        const key = id(n);
        if (sent.has(key)) return key;
        sent.add(key);
        if (n.nodeType === 3) rows.push([key, "#", n.data]);
        else {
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
      if (first || [...dirty].some((n) => document.head.contains(n)))
        packet.css = css();
      if (first || dirty.has(document.documentElement))
        packet.html = attrs(document.documentElement);
      if (first) packet.root = visit(document.body);
      else
        for (const n of dirty)
          if (ids.has(n) && document.body.contains(n)) visit(n);
      for (const n of scrolled)
        if (ids.has(n) && n.isConnected)
          offsets.push([id(n), n.scrollLeft, n.scrollTop]);
      // Resolve references only after new nodes have received IDs.
      packet.selection = selectedRange();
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

// Pull at most one patch at a time, with backpressure. No observer continues
// streaming after a disconnect or switching apps.
export function domStream(cdp, client, onSize) {
  let seq = -1,
    objectId,
    timer,
    stopped = false;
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
  const invoke = (method) =>
    rpc("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: method,
      returnByValue: true,
    });
  async function tick() {
    try {
      if (stopped) return;
      if (client.bufferedAmount < 512 * 1024) {
        const { result } = await invoke("function(){return this.read()}");
        if (stopped) return;
        if (result.value) {
          const packet = result.value;
          onSize(packet.width, packet.height);
          client.send(JSON.stringify(packet));
        }
      }
      timer = setTimeout(tick, 65);
    } catch {
      if (!stopped) client.close(4012, "DOM interrupted");
    }
  }
  async function start() {
    try {
      const { frameTree } = await rpc("Page.getFrameTree", {});
      if (stopped) return;
      const { executionContextId } = await rpc("Page.createIsolatedWorld", {
        frameId: frameTree.frame.id,
        worldName: "MirrorDOM",
      });
      if (stopped) return;
      const { result } = await rpc("Runtime.evaluate", {
        contextId: executionContextId,
        expression: "(" + observeDocument.toString() + ")()",
      });
      objectId = result.objectId;
      if (!objectId) throw Error("Missing document");
      tick();
    } catch {
      if (!stopped) client.close(4012, "DOM unavailable");
    }
  }
  start();
  return () => {
    stopped = true;
    clearTimeout(timer);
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
  };
}
