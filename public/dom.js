// Build inert nodes in an isolated, script-free frame. Do not parse remote markup.
export function mirrorDOM(frame) {
  const doc = frame.contentDocument;
  const caret = document.querySelector("#caret");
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
  const selection = doc.createElement("style");
  doc.head.replaceChildren(style, selection);
  const surface = frame.parentElement;
  const view = frame.contentWindow;
  const nodes = new Map([[0, doc.documentElement]]);
  const marker = "data-mirror-hover";
  const highlight = "mirror-remote-selection";
  let hovered = new Set(),
    reading = false,
    latestHover,
    latestRange;
  function paintHover() {
    const current = new Set();
    if (!reading && latestHover) {
      for (const key of latestHover.path) {
        const el = nodes.get(key);
        if (el) current.add(el);
      }
    }
    for (const el of hovered) if (!current.has(el)) el.removeAttribute(marker);
    for (const el of current) if (!hovered.has(el)) el.setAttribute(marker, "");
    hovered = current;
    const cursor = latestHover?.cursor;
    surface.style.cursor = !reading && /^[a-z-]+$/.test(cursor) ? cursor : "";
  }
  function paintSelection() {
    // A Custom Highlight never focuses the iframe or overwrites local selection.
    const registry = view.CSS.highlights;
    if (!registry) return;
    registry.delete(highlight);
    if (reading || !latestRange) return;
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
  function select(enabled) {
    reading = enabled;
    paintHover();
    paintSelection();
    selection.textContent = enabled
      ? "*{user-select:text!important;cursor:text!important}"
      : "";
    if (!enabled) doc.getSelection()?.removeAllRanges();
  }
  const svg = "http://www.w3.org/2000/svg";
  function attributes(el, list) {
    const names = new Set(list.map(([name]) => name));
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
    if (el.localName === "input") el.checked = names.has("checked");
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
      }
      if (tag === "#") {
        n.data = attrs;
        continue;
      }
      attributes(n, attrs);
      const next = children.map((k) => nodes.get(k)).filter(Boolean);
      for (let i = 0; i < next.length; i++)
        if (n.childNodes[i] !== next[i])
          n.insertBefore(next[i], n.childNodes[i] || null);
      while (n.childNodes.length > next.length) {
        orphaned.add(n.lastChild);
        n.lastChild.remove();
      }
    }
    if (orphaned.size)
      for (const [key, n] of nodes) if (!n.isConnected) nodes.delete(key);
    for (const [key, x, y] of p.offsets) nodes.get(key)?.scrollTo(x, y);
    if (p.hover) latestHover = p.hover;
    latestRange = p.selection;
    paintHover();
    paintSelection();
    drawCaret(p);
  }
  return {
    apply,
    select,
    clear() {
      latestRange = latestHover = null;
      paintHover();
      paintSelection();
      caret.hidden = true;
      guards.abort();
      doc.body.replaceChildren();
      attributes(doc.documentElement, []);
      attributes(doc.body, []);
      doc.head.replaceChildren();
      nodes.clear();
    },
  };
}
