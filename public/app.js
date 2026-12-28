import { allowedEdit, shortcut } from "./editing.js";
import "./activity.js";
import { bindBoard } from "./board.js";
import { bindLayout } from "./layout.js";
import { boundedSize, viewportSize } from "./viewport.js";
import { savedTabs, restoreTabs, tabId, tabStorage } from "./workspace.js";
import { picker, symbol } from "./picker.js";
import { latency } from "./latency.js";
import { bindKeyboard } from "./keyboard.js";
import { openStream, stopStream, zoomSteps as steps } from "./stream.js";
const $ = (s) => document.querySelector(s);
const view = $("#viewport"),
  keys = $("#keys"),
  form = $("form"),
  plane = $("#plane"),
  template = $(".tile").cloneNode(true);
let active = makeTile($(".tile"));
active.node.classList.add("active");
const input = {};
const tiles = new Map();
let multiple = false,
  resumeMultiple = false,
  resumeLayout;
const saved = (key, fallback) => {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
};
function save(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}
let mode, route;
let roundTrip = 170;
const meter = latency(
  (ms, timeout) => {
    roundTrip = ms ?? 170;
    for (const el of document.querySelectorAll(".rtt")) {
      el.textContent = ms == null ? (timeout ? "未测得" : "— ms") : ms + " ms";
      el.dataset.level =
        ms == null
          ? "unknown"
          : ms < 100
            ? "fast"
            : ms < 250
              ? "medium"
              : "slow";
      el.title = timeout
        ? "未收到心跳回复，请确认客户端版本"
        : "控制页经服务器到被控电脑的往返延迟，每 5 秒更新";
      $("#expand").title = "展开工具栏 · " + el.title;
    }
  },
  (ws) => {
    if (active.socket === ws && live) connect(0, true);
  },
);
const profileButton = $("#profile"),
  accountMenu = $("#accountMenu");
// One stylesheet for the current account and desktop, in this page only.
let profileKey, profileRequest, lastStyle;
const pairing = document.documentElement.dataset.auth === "pairing";
if (pairing) {
  $(".provider").textContent =
    location.protocol === "https:"
      ? "配对码模式 · 密码登录"
      : "配对码模式 · HTTP 未加密";
  $("#logout").title = "退出登录";
}
function showProfile({ name = "", username = "" } = {}) {
  const label = name || username || (pairing ? "共享用户" : "Microsoft 账号");
  $("#displayName").textContent = label;
  $("#username").textContent = username;
  $("#username").hidden = !username || username === label;
  const words = (name || username.split("@")[0]).match(/[\p{L}\p{N}]+/gu) ?? [];
  const first = (word) => Array.from(word ?? "")[0] || "";
  const initials =
    first(words[0]) + (words.length > 1 ? first(words.at(-1)) : "");
  for (const avatar of document.querySelectorAll(".avatar"))
    avatar.textContent = initials.toUpperCase() || "M";
}
async function account(signedIn, key, devices) {
  const storage = signedIn && !key ? null : tabStorage(key);
  if (storage !== tabsKey) {
    if (tabsKey) {
      drafts.clear();
      selected = null;
      $("#draft").value = "";
      if (route) return location.reload();
    }
    tabsKey = storage;
    tabs = restoreTabs(storage ? saved(storage, "[]") : "[]", devices);
    resumeLayout = layout.load(tabs).resume;
    renderTabs();
  }
  profileButton.hidden = !signedIn;
  if (!signedIn || profileKey !== key) lastStyle = null;
  if (!signedIn) {
    profileRequest?.abort();
    profileKey = undefined;
    accountMenu.hidePopover();
    showProfile();
    return;
  }
  if (key === profileKey) return;
  profileKey = undefined;
  profileRequest?.abort();
  const request = (profileRequest = new AbortController());
  showProfile();
  try {
    const response = await fetch("/api/me", {
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(6000)]),
    });
    if (!response.ok) return;
    const info = await response.json();
    if (request.signal.aborted) return;
    showProfile(info);
    profileKey = key;
  } catch {
    /* Keep account actions available during a transient error. */
  }
}
function placeProfile() {
  const rect = profileButton.getBoundingClientRect();
  const top = $("#toolbar").getBoundingClientRect().bottom + 6;
  accountMenu.style.top = top + "px";
  accountMenu.style.right = Math.max(10, innerWidth - rect.right) + "px";
  accountMenu.style.maxHeight = Math.max(90, innerHeight - top - 10) + "px";
}
accountMenu.addEventListener("beforetoggle", (e) => {
  const open = e.newState === "open";
  profileButton.setAttribute("aria-expanded", open);
  if (open) placeProfile();
});
window.addEventListener("resize", () => {
  if (accountMenu.matches(":popover-open")) placeProfile();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) accountMenu.hidePopover();
});

const drafts = new Map();
let selected;
const { open: openPicker, close: closePicker } = picker({
  saved,
  save,
  launch,
  restore,
  account,
  viewing: (host, app) => tiles.get(host + "/" + app)?.live,
  forgetDevice(host) {
    for (const [id, tab] of tabs) {
      if (tab.host !== host || tab === route) continue;
      tabs.delete(id);
      drafts.delete(id);
      if (selected === id) {
        selected = null;
        $("#draft").value = "";
      }
    }
    if (saved("mirror.host", "") === host) save("mirror.host", "");
    save("mirror.app." + host, "");
    rememberTabs();
    renderTabs();
  },
});
let tabs = new Map(),
  tabsKey,
  switching;
function rememberTabs() {
  if (tabsKey) save(tabsKey, savedTabs(tabs));
}
function renderTabs() {
  const list = $("#tabs");
  $("#workspace").hidden = !tabs.size;
  list.replaceChildren();
  const apps = new Set();
  list.classList.remove("duplicate");
  for (const [id, tab] of tabs) {
    if (apps.has(tab.app)) list.classList.add("duplicate");
    apps.add(tab.app);
    const row = document.createElement("div"),
      select = document.createElement("button"),
      remove = document.createElement("button");
    row.className = "tab";
    const appLabel = document.createElement("strong"),
      device = document.createElement("span");
    appLabel.textContent = tab.app === "dsh" ? "DSH" : tab.appName;
    device.textContent = tab.deviceName;
    select.append(symbol(tab.app), appLabel, device);
    select.setAttribute("aria-label", tab.appName + " · " + tab.deviceName);
    select.title =
      tab.deviceName + " · " + tab.appName + " · " + tab.streamName;
    select.setAttribute("aria-pressed", route === tab);
    select.onclick = () => jump(tab);
    remove.append(symbol("close"));
    remove.title = "关闭 " + tab.appName + " · " + tab.deviceName;
    remove.setAttribute("aria-label", remove.title);
    remove.onclick = () => {
      switching?.abort();
      const index = [...tabs.keys()].indexOf(id);
      tabs.delete(id);
      rememberTabs();
      drafts.delete(id);
      if (selected === id) {
        selected = null;
        $("#draft").value = "";
      }
      if (route !== tab) return renderTabs();
      const next = [...tiles.values()].find(
        (t) => t !== active && t.live && t.socket.readyState === 1,
      );
      if (next && !gesture && !awaiting && !pausedAt) {
        focusTile(next);
        return;
      }
      choose();
      const remaining = [...tabs.values()];
      const neighbor = remaining[index] ?? remaining.at(-1);
      if (neighbor) jump(neighbor, true);
    };
    row.append(select, remove);
    list.append(row);
  }
  revealActiveTab();
  syncTiles();
}
function revealActiveTab() {
  const tabs = $("#tabs");
  const active = tabs.querySelector('[aria-pressed="true"]')?.parentElement;
  if (!active) return;
  const outer = tabs.getBoundingClientRect(),
    inner = active.getBoundingClientRect();
  if (inner.right > outer.right)
    tabs.scrollLeft += inner.right - outer.right + 2;
  else if (inner.left < outer.left)
    tabs.scrollLeft -= outer.left - inner.left + 2;
}
new ResizeObserver(revealActiveTab).observe($("#tabs"));
async function jump(tab, automatic = false) {
  switching?.abort();
  if (route === tab) return restore();
  const tile = tiles.get(tabId(tab));
  if (tile?.live) return focusTile(tile);
  if (tile?.socket) return;
  const controller = (switching = new AbortController());
  const item = $("#tabs").children[[...tabs.keys()].indexOf(tabId(tab))];
  item.classList.add("loading");
  try {
    const response = await fetch("/api/devices?offline=1", {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
    });
    if (response.status === 401) return location.replace("/");
    if (!response.ok) throw Error();
    if (
      tabsKey &&
      tabStorage(response.headers.get("X-KiteDock-User")) !== tabsKey
    )
      return location.reload();
    const host = (await response.json()).find((d) => d.id === tab.host);
    if (controller.signal.aborted) return;
    const app = host?.apps.find((a) => a.id === tab.app);
    if (!app?.online || app.busy || !app.channels.includes(tab.mode))
      return openPicker(
        route,
        app?.busy
          ? "另一页面正在控制这个应用。"
          : "此桌面暂时不可用，请检查设备和应用状态。",
        tab,
      );
    save("mirror.host", tab.host);
    save("mirror.app." + tab.host, tab.app);
    if (app.channels.length > 1) save("mirror.mode", tab.mode);
    launch({ ...tab, deviceName: host.label, appName: app.label }, automatic);
  } catch {
    if (!controller.signal.aborted)
      openPicker(route, "暂时无法确认设备状态，请刷新重试。", tab);
  } finally {
    item.classList.remove("loading");
  }
}
function restore() {
  if (live && form.hidden) keys.focus({ preventScroll: true });
}
function choose(message = "") {
  if (!message) lastStyle = null;
  disconnect();
  resumeMultiple = false;
  switching?.abort();
  route = null;
  renderTabs();
  document.body.classList.add("choosing");
  $("section").hidden = true;
  setFolded(false);
  openPicker(null, message);
}
function launch(next, automatic = false, takeover = false) {
  closePicker();
  switching?.abort();
  const tile = tiles.get(tabId(next));
  if (tile?.live && tile.tab.mode === next.mode) return focusTile(tile);
  tabs.set(tabId(next), next);
  if (!route && resumeLayout === tabId(next) && tabs.size > 1)
    resumeMultiple = true;
  resumeLayout = null;
  rememberTabs();
  if (multiple && tile !== active) {
    if (tile) removeTile(tile);
    const added = mountTile(next);
    renderTabs();
    if (!tile) board.moveTo(layout.center());
    added.ready.then(() => {
      if (
        tiles.get(tabId(next)) === added &&
        !document.hidden &&
        !added.request
      )
        startTile(added, !takeover);
    });
    return;
  }
  route = next;
  showRoute();
  setFolded(saved(toolbarKey, "open") === "folded");
  connect(0, automatic);
}
function showRoute() {
  mode = route.mode;
  document.body.classList.remove("choosing");
  renderTabs();
  $("#switch").title = route.deviceName + " · " + route.appName + " · 切换连接";
  $("#stream").textContent = route.streamName;
  $(".channel-mark path").setAttribute(
    "d",
    mode === "dom" ? "M3 9h18M9 9v11" : "m10 9 5 3-5 3Z",
  );
}
$("#add").onclick = $("#switch").onclick = () => {
  switching?.abort();
  openPicker(route);
};
let retryTimer,
  live = false,
  actual = false,
  gesture,
  click,
  deadline,
  idleTimer,
  pausedAt = 0,
  serial = 0,
  awaiting = 0,
  refocus = false;
function send(message) {
  if (
    !$("#routes").open &&
    !document.hidden &&
    !pausedAt &&
    !awaiting &&
    live &&
    active.socket?.readyState === WebSocket.OPEN
  )
    active.socket.send(JSON.stringify(message));
}
function makeTile(node) {
  const tile = {
    node,
    surface: node.querySelector(".surface"),
    canvas: node.querySelector("canvas"),
    frame: node.querySelector("iframe"),
    caption: node.querySelector(".caption"),
    remoteZoom: 100,
    ready: Promise.resolve(),
  };
  for (const edge of ["n", "e", "s", "w", "ne", "nw", "se", "sw"]) {
    const grip = document.createElement("div");
    grip.className = "grip";
    grip.setAttribute("aria-hidden", "true");
    grip.dataset.edge = edge;
    grip.title = "拖动调整窗口尺寸，按住 Shift 只调整画布";
    node.append(grip);
  }
  tile.caption.onclick = (event) => {
    if (tile.live) return focusTile(tile, event.pointerType === "touch");
    if (!tile.socket) joinTiles([tile]);
  };
  return tile;
}
function caption(tile, state) {
  const { appName, deviceName, streamName } = tile.tab;
  const name = appName + " · " + deviceName;
  tile.caption.hidden = !multiple;
  tile.node.dataset.hint = tile.live
    ? ""
    : state === "连接中"
      ? "正在连接…"
      : state === "已占用"
        ? "其他页面正在控制，点击重试"
        : "点击重新连接";
  tile.caption.querySelector("strong").textContent = name;
  tile.caption.querySelector("span").textContent = state;
  tile.caption.title =
    name +
    " · " +
    streamName +
    (tile.live ? " · 拖动移动，双击聚焦或还原" : " · 点击重试");
  tile.caption.setAttribute("aria-pressed", tile === active);
}
function sizeTile(tile, maxWidth, maxHeight) {
  const { width, height, surface, frame } = tile;
  if (!width || !height) return;
  const scale =
    actual && !board.enabled
      ? 1
      : Math.min(maxWidth / width, maxHeight / height);
  const w = multiple ? width * scale : Math.round(width * scale),
    h = multiple ? height * scale : Math.round(height * scale);
  surface.style.width = w + "px";
  surface.style.height = h + "px";
  frame.style.width = width + "px";
  frame.style.height = height + "px";
  frame.style.transform = "scale(" + w / width + "," + h / height + ")";
}
function fit() {
  if (document.body.classList.contains("choosing")) return;
  const pad = parseFloat(getComputedStyle(view).padding) * 2;
  const w = view.clientWidth - pad,
    h = view.clientHeight - pad;
  if (!multiple) {
    plane.style.width = plane.style.height = "";
    return sizeTile(active, w, h);
  }
  layout.render(w, h);
}
function removeTile(tile) {
  tiles.delete(tabId(tile.tab));
  if (tile === active) return;
  stopStream(tile);
  tile.node.remove();
}
function syncTiles() {
  $("#multiple").hidden = tabs.size < 2;
  if (!multiple) return;
  if (tabs.size < 2) return setMultiple(false);
  for (const [id, tile] of tiles) if (!tabs.has(id)) removeTile(tile);
  fit();
  layout.cameraChanged();
}
function mountTile(tab) {
  const tile = tab === route ? active : makeTile(template.cloneNode(true));
  tile.tab = tab;
  tile.caption.querySelector(".symbol")?.remove();
  tile.caption.prepend(symbol(tab.app));
  tiles.set(tabId(tab), tile);
  caption(tile, tile === active ? "控制中" : "连接中");
  if (tile !== active) {
    // DOM snapshots must land in the sandboxed frame, not its initial blank document.
    if (tab.mode === "dom")
      tile.ready = new Promise((resolve) =>
        tile.frame.addEventListener("load", resolve, { once: true }),
      );
    plane.append(tile.node);
  }
  return tile;
}
function setMultiple(value) {
  if (!value) layout.close(!live);
  multiple = value;
  $("#arrange").hidden = !value;
  $("#multiple").setAttribute("aria-pressed", value);
  plane.classList.toggle("multiple", value);
  if (value) {
    const pending = [...tabs.values()]
      .map(mountTile)
      .filter((tile) => tile !== active);
    syncTiles();
    joinTiles(pending);
  } else {
    for (const tile of tiles.values()) removeTile(tile);
    active.caption.hidden = true;
  }
  if (board.enabled) board.reset();
  if (value) layout.open();
}
$("#multiple").onclick = () => {
  switching?.abort();
  setMultiple(!multiple);
};

async function joinTiles(pending) {
  if (!pending.length || document.hidden) return;
  const request = {};
  for (const tile of pending) {
    tile.request = request;
    caption(tile, "连接中");
  }
  function valid(tile) {
    return (
      !document.hidden &&
      tile !== active &&
      tile.request === request &&
      tiles.get(tabId(tile.tab)) === tile
    );
  }
  let devices;
  try {
    const response = await fetch("/api/devices?offline=1", {
      signal: AbortSignal.timeout(6000),
    });
    if (!pending.some(valid)) return;
    if (response.status === 401) return location.replace("/");
    if (!response.ok) throw Error();
    if (
      tabsKey &&
      tabStorage(response.headers.get("X-KiteDock-User")) !== tabsKey
    )
      return location.reload();
    devices = await response.json();
  } catch {
    for (const tile of pending) if (valid(tile)) caption(tile, "点击重试");
    return;
  }
  for (const tile of pending) {
    if (!valid(tile)) continue;
    const { host, app, mode } = tile.tab;
    const entry = devices
      .find((d) => d.id === host)
      ?.apps.find((a) => a.id === app);
    if (!entry?.online || !entry.channels.includes(mode) || entry.busy) {
      caption(tile, entry?.busy ? "已占用" : "不可用");
      continue;
    }
    tile.ready.then(() => {
      if (valid(tile)) startTile(tile, true);
    });
  }
}

function selectDraft() {
  const target = tabId(route);
  if (selected !== target) {
    if (selected) drafts.set(selected, $("#draft").value);
    selected = target;
    $("#draft").value = drafts.get(target) || "";
  }
  if (lastStyle?.target !== target) lastStyle = null;
}
function focusTile(tile, touch = false) {
  if (tile === active) return restore();
  if (
    !tile.live ||
    tile.socket?.readyState !== 1 ||
    pausedAt ||
    awaiting ||
    gesture
  )
    return;
  switching?.abort();
  tools.hidePopover();
  clipPanel.hidePopover();
  resetEdits();
  keyboard.reset();
  keys.blur();
  click = null;
  const old = active;
  old.mirror?.resetPointer();
  for (const key of Object.keys(input)) old.surface[key] = null;
  old.node.classList.remove("active");
  active = tile;
  active.node.classList.add("active");
  Object.assign(active.surface, input);
  caption(old, "实时");
  caption(active, "控制中");
  route = active.tab;
  save("mirror.host", route.host);
  save("mirror.app." + route.host, route.app);
  selectDraft();
  showRoute();
  showQuality();
  status("实时");
  if (!touch) restore();
}

function availableSize() {
  const padding = 2 * parseFloat(getComputedStyle(view).padding);
  if (view.clientWidth && view.clientHeight)
    return boundedSize(view.clientWidth - padding, view.clientHeight - padding);
}
let adaptTimer;
function adaptWindows() {
  clearTimeout(adaptTimer);
  adaptTimer = setTimeout(() => {
    if (document.hidden || !live || pausedAt || awaiting) return;
    if (multiple) for (const tile of tiles.values()) tile.adapt?.();
    else active.adapt?.();
  }, 200);
}
new ResizeObserver(() => {
  fit();
  adaptWindows();
}).observe(view);
function setFolded(folded) {
  document.body.classList.toggle("folded", folded);
  for (const id of ["#expand", "#collapse"])
    $(id).setAttribute("aria-expanded", !folded);
  if (folded) {
    accountMenu.hidePopover();
    clipPanel.hidePopover();
    tools.hidePopover();
    form.hidden = true;
    $("#keyboard").setAttribute("aria-pressed", "false");
  }
  fit();
}
const toolbarKey = "kitedock.toolbar";
function toggleToolbar(folded) {
  setFolded(folded);
  if (live) keys.focus({ preventScroll: true });
  try {
    localStorage.setItem(toolbarKey, folded ? "folded" : "open");
  } catch {
    // Browsers with storage disabled can still toggle for this session.
  }
}
$("#expand").onclick = () => toggleToolbar(false);
$("#collapse").onclick = () => toggleToolbar(true);
const tools = $("#tools");
function labelZoom() {
  $("#resolution").textContent = live
    ? active.width + " × " + active.height
    : "";
  $("#normal").textContent = active.remoteZoom + "%";
  $("#normal").setAttribute(
    "aria-label",
    "远端缩放 " + active.remoteZoom + "%，点击还原",
  );
  const busy =
    !live || !!active.pendingZoom || !!active.pendingSize || !!awaiting;
  const locked = !active.canZoom || busy;
  $("#windowSize").disabled = $("#applySize").disabled =
    !active.canResize || busy;
  const size = active.appliedSize;
  $("#dimensions").textContent = size ? size.width + " × " + size.height : "";
  $("#sizeNote").textContent =
    live && !active.canResize
      ? "调整窗口尺寸需升级桌面客户端"
      : active.pendingSize
        ? "正在调整窗口…"
        : active.sizeError || "";
  $("#smaller").disabled = locked || active.remoteZoom === steps[0];
  $("#larger").disabled = locked || active.remoteZoom === steps.at(-1);
  $("#normal").disabled = locked || active.remoteZoom === 100;
  $("#toolNote").textContent =
    !active.canZoom && live ? "升级桌面客户端后可用" : "";
  $("#fit").setAttribute("aria-pressed", !actual && !board.enabled);
  $("#original").setAttribute("aria-pressed", actual && !board.enabled);
}
function placeTools() {
  const rect = $("#zoom").getBoundingClientRect();
  tools.style.top = Math.round(rect.bottom + 7) + "px";
  tools.style.right =
    Math.max(8, Math.min(innerWidth - 258, innerWidth - rect.right - 24)) +
    "px";
  tools.style.maxHeight = Math.max(80, innerHeight - rect.bottom - 16) + "px";
}
tools.addEventListener("beforetoggle", (e) => {
  const open = e.newState === "open";
  $("#zoom").setAttribute("aria-expanded", open);
  if (open) {
    showSize();
    labelZoom();
    placeTools();
  }
});
const sizeMenu = $("#windowSize"),
  widthField = $("#windowWidth"),
  heightField = $("#windowHeight");
function showSize() {
  const size = active.appliedSize;
  sizeMenu.value =
    active.viewport === "auto"
      ? "auto"
      : size
        ? size.width + "x" + size.height
        : "native";
  if (!sizeMenu.value) sizeMenu.value = "custom";
  $("#customSize").hidden = sizeMenu.value !== "custom";
  widthField.value =
    size?.width ?? Math.round((active.width * active.remoteZoom) / 100);
  heightField.value =
    size?.height ?? Math.round((active.height * active.remoteZoom) / 100);
}
function changeWindow(value) {
  if (!live || document.hidden || pausedAt || awaiting) return;
  active.sizeError = "";
  active.setViewport?.(value);
  labelZoom();
}
sizeMenu.onchange = () => {
  const value = sizeMenu.value;
  $("#customSize").hidden = value !== "custom";
  if (value === "custom") return widthField.select();
  if (value === "native" || value === "auto")
    return changeWindow(value === "auto" ? value : null);
  const [width, height] = value.split("x").map(Number);
  changeWindow({ width, height });
};
$("#applySize").onclick = () => {
  const size = viewportSize({
    width: widthField.valueAsNumber,
    height: heightField.valueAsNumber,
  });
  if (!size) {
    $("#sizeNote").textContent =
      "最小 320 × 240，每边最多 3840，面积不超过 3840 × 2160。";
    return;
  }
  changeWindow(size);
};
$("#customSize").onkeydown = (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    $("#applySize").click();
  }
};
window.addEventListener("resize", () => {
  if (tools.matches(":popover-open")) placeTools();
});
function changeZoom(step) {
  if (!live || pausedAt || awaiting || document.hidden || $("#routes").open)
    return;
  const percent = step ? steps[steps.indexOf(active.remoteZoom) + step] : 100;
  active.setZoom?.(percent);
  labelZoom();
}
$("#smaller").onclick = () => changeZoom(-1);
$("#larger").onclick = () => changeZoom(1);
$("#normal").onclick = () => changeZoom(0);
for (const id of ["fit", "original"])
  $("#" + id).onclick = () => {
    board.close();
    actual = id === "original";
    fit();
    labelZoom();
  };
let qualityPreference = "balanced";
const qualityOptions = [...document.querySelectorAll("[data-quality]")];
for (const button of qualityOptions)
  button.onclick = () => {
    qualityPreference = button.dataset.quality;
    send({ type: "quality", quality: qualityPreference });
  };
$("#resync").onclick = () => {
  if (!route || $("#routes").open) return;
  tools.hidePopover();
  connect();
};
function status(name, title = "", description = "", spin = false) {
  live = !title;
  document.body.classList.toggle("live", live);
  $("#state").textContent = name;
  labelZoom();
  $("section").hidden = live;
  $("section h2").textContent = title;
  $("section p").textContent = description;
  $(".pulse").hidden = !spin;
  $("#retry").hidden = live;
  $("#again").hidden = live || spin;
  $("#zoom").disabled = !route;
  $("#switch").disabled = !live;
  $("#add").disabled = !live;
  $("#pause").disabled = !live;
  $("#keyboard").disabled = !live;
  $("#board").disabled = $("#clipboard").disabled = !live;
  if (live) {
    clearTimeout(deadline);
    if (active.socket && !document.hidden) meter.start(active.socket);
    if (resumeMultiple) {
      resumeMultiple = false;
      if (tabs.size > 1) {
        board.open();
        setMultiple(true);
      }
    }
  }
  if (!live) {
    tools.hidePopover();
    clipPanel.hidePopover();
    if (board.enabled) board.close();
    cancelGesture();
    click = null;
    resetEdits();
    keyboard.reset();
    form.hidden = true;
    $("#keyboard").setAttribute("aria-pressed", "false");
    keys.blur();
  }
}
let autoResume = false;
function suspend() {
  for (const tile of tiles.values()) {
    if (tile === active) continue;
    tile.request = null;
    stopStream(tile);
    caption(tile, "已暂停");
  }
  if (!active.socket || pausedAt) return;
  meter.stop();
  tools.hidePopover();
  clipPanel.hidePopover();
  board.cancel();
  layout.cancel();
  active.mirror?.resetPointer();
  refocus = document.activeElement === keys;
  resetEdits();
  keyboard.reset();
  keys.blur();
  cancelGesture();
  click = null;
  if (live && active.canPause && active.socket.readyState === WebSocket.OPEN) {
    clearTimeout(deadline);
    awaiting = 0;
    pausedAt = Date.now();
    active.socket.send('{"type":"pause"}');
    idleTimer = setTimeout(coldResume, 90000);
  } else coldResume();
}
function coldResume() {
  disconnect();
  if (document.hidden) autoResume = true;
  else connect(0, true);
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return suspend();
  if (autoResume) return connect(0, true);
  if (!pausedAt) return;
  joinTiles([...tiles.values()].filter((tile) => tile !== active));
  clearTimeout(idleTimer);
  if (
    active.socket?.readyState !== WebSocket.OPEN ||
    Date.now() - pausedAt >= 90000
  )
    return coldResume();
  pausedAt = 0;
  awaiting = ++serial;
  $("#state").textContent = "同步中";
  document.body.classList.add("syncing");
  active.socket.send(JSON.stringify({ type: "resume", serial }));
  deadline = setTimeout(coldResume, 4000);
});
window.addEventListener("pagehide", () => {
  lastStyle = null;
  if (!active.socket) return;
  disconnect();
  autoResume = true;
});
window.addEventListener("pageshow", () => {
  if (autoResume && !document.hidden) connect(0, true);
});
$("#manage").onclick = () => location.assign("/devices.html");
$("#logout").onclick = async () => {
  lastStyle = null;
  accountMenu.hidePopover();
  disconnect();
  try {
    const response = await fetch("/auth/logout", { method: "POST" });
    if (response.ok) {
      try {
        for (const name of Object.keys(localStorage))
          if (name === "mirror.host" || name.startsWith("mirror.app."))
            localStorage.removeItem(name);
      } catch {}
      return location.replace("/");
    }
  } catch {}
  choose("未能注销，请再次尝试。");
};
function disconnect() {
  resumeMultiple ||= multiple;
  meter.stop();
  autoResume = false;
  clearTimeout(retryTimer);
  clearTimeout(deadline);
  clearTimeout(idleTimer);
  document.body.classList.remove("syncing");
  pausedAt = awaiting = 0;
  stopStream(active);
  status("已断开", "已断开画面与输入");
}
// A hidden or temporarily offline tab must not take control back from another viewer.
// randomUUID is unavailable on HTTP LAN origins. The relay accepts a
// random page identifier for reconnects, separate from the session cookie.
const viewerId =
  crypto.randomUUID?.() ??
  Array.from(crypto.getRandomValues(new Uint8Array(18)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
function connect(attempt = 0, recovering = false) {
  if (!route) return;
  disconnect();
  if (document.hidden) {
    autoResume = true;
    return;
  }
  $("#quality").hidden = true;
  status("连接中", "正在连接 " + route.appName, "正在连接中继服务器…", true);
  selectDraft();
  active.tab = route;
  startTile(active, recovering, attempt);
}
function showQuality() {
  $("#quality").hidden = !active.quality;
  for (const button of qualityOptions)
    button.setAttribute(
      "aria-pressed",
      button.dataset.quality === active.quality,
    );
}

function startTile(tile, recovering, attempt = 0) {
  const target = tabId(tile.tab);
  const end = Date.now() + 90000;
  let firstQuality = true;
  function failed(message) {
    stopStream(tile);
    caption(tile, message);
  }
  openStream(tile, {
    viewerId,
    recovering,
    storageKey: tabsKey,
    availableSize,
    zoomTimeout() {
      if (tile !== active) return;
      labelZoom();
      $("#toolNote").textContent = "未收到响应，请刷新画面";
    },
    cached: lastStyle?.target === target ? lastStyle : null,
    saveStyle(style) {
      if (tile === active && profileKey) lastStyle = style;
    },
    progress(message, failure) {
      if (tile.live) return;
      if (tile === active) $("section p").textContent = message;
      clearTimeout(tile.deadline);
      tile.deadline = setTimeout(
        () => {
          if (tile === active) choose(failure);
          else failed("连接超时");
        },
        Math.min(20000, end - Date.now()),
      );
    },
    resize() {
      fit();
      if (tile === active) labelZoom();
    },
    activity() {
      if (tile === active) meter.activity();
    },
    ready() {
      if (tile === active) status("实时");
      else caption(tile, "实时");
    },
    update(packet) {
      if (packet?.type === "viewport") {
        tile.sizeError = packet.failed
          ? "尺寸调整失败，请尝试较小尺寸或还原应用缩放。"
          : "";
        if (tile === active) {
          if (packet.failed && !tools.matches(":popover-open"))
            feedback(tile.sizeError);
          // Opening a mobile keyboard can trigger an automatic resize while
          // the user is still typing a custom value.
          if (!$("#customSize").contains(document.activeElement)) showSize();
          labelZoom();
        }
        return;
      }
      if (packet?.type === "quality" && firstQuality) {
        firstQuality = false;
        if (packet.quality === "balanced" && qualityPreference !== "balanced")
          tile.socket.send(
            JSON.stringify({ type: "quality", quality: qualityPreference }),
          );
      }
      if (tile !== active || !packet) return;
      if (packet.type === "clipboard") return showClip(packet);
      if (packet.type === "quality") return showQuality();
      if (packet.type === "zoom") {
        labelZoom();
        if (packet.failed) $("#toolNote").textContent = "此应用暂不支持缩放";
      }
      if (packet.type === "pong") return meter.pong(packet.id);
      if (packet.type !== "dom") return;
      syncEditing(packet);
      if (packet.touchId && keyboard.isTouch())
        keyboard.confirmTouch(
          packet.touchId,
          tile.mirror.focusedEditor(packet.focused),
        );
      if (awaiting && packet.resumed === awaiting) {
        clearTimeout(deadline);
        awaiting = 0;
        adaptWindows();
        document.body.classList.remove("syncing");
        $("#state").textContent = "实时";
        meter.start(tile.socket);
        if (refocus && !$("#routes").open) keys.focus({ preventScroll: true });
      }
      positionKeys();
    },
    closed(e) {
      if (tile === active) return activeClosed(e, attempt, target);
      failed(
        e.code === 4014
          ? "已停止投屏"
          : e.code === 4001
            ? "已占用"
            : "点击重试",
      );
    },
  });
}
function activeClosed(e, attempt, target) {
  if (e.code === 4004 || e.code === 4003) return location.replace("/");
  if (e.code === 1006)
    fetch("/api/devices", { signal: AbortSignal.timeout(5000) })
      .then((r) => {
        if (
          r.status === 401 &&
          !active.socket &&
          route &&
          tabId(route) === target
        )
          location.replace("/");
      })
      .catch(() => {});
  if (e.code === 4014)
    return choose("已停止此应用的投屏。可在「我的设备」重新启动投屏。");
  if (e.code === 4001)
    return choose("另一页面正在控制这个应用。如需切回，请选择「接管控制」。");
  if (e.code === 4013)
    return choose("被控电脑已上线，但画面连接超时。请检查被控端网络后重试。");
  if (!live && e.code === 4012 && mode === "dom")
    return choose("无法采集或还原 DOM 首帧，请重试或改用画面流。");
  const failedBeforeFrame = !live;
  if (failedBeforeFrame && !document.hidden && attempt >= 2) {
    return choose(
      "连续 3 次未收到首帧（连接代码 " +
        e.code +
        "）。请检查网络，或尝试另一通道。",
    );
  }
  disconnect();
  if (document.hidden || e.code === 4008) return coldResume();
  status(
    "连接中断",
    e.code === 4012 ? "DOM 流连接中断" : "暂时无法连接 " + route.appName,
    e.code === 4012
      ? "可以返回设置，改用画面流。3 秒后自动重试。"
      : "请确认 " +
          route.deviceName +
          " 仍在线，并已共享 " +
          route.appName +
          "。3 秒后自动重试。",
  );
  retryTimer = setTimeout(
    () => connect(failedBeforeFrame ? attempt + 1 : 0, true),
    3000,
  );
}
$("#again").onclick = () => connect();
$("#retry").onclick = $("#pause").onclick = () => {
  choose();
};
document.addEventListener("fullscreenchange", () => {
  $("#full").setAttribute(
    "aria-label",
    document.fullscreenElement ? "退出全屏" : "进入全屏",
  );
  $("#full").setAttribute("aria-pressed", !!document.fullscreenElement);
});
$("#full").onclick = () =>
  document.fullscreenElement
    ? document.exitFullscreen()
    : document.documentElement.requestFullscreen();
$("#keyboard").onclick = (e) => {
  form.hidden = !form.hidden;
  e.currentTarget.setAttribute("aria-pressed", !form.hidden);
  if (!form.hidden) $("#draft").focus();
  else restore();
};
const mods = (e) =>
  Number(e.altKey) +
  2 * Number(e.ctrlKey) +
  4 * Number(e.metaKey) +
  8 * Number(e.shiftKey);
let nextTap = 0;
const keyboard = bindKeyboard(keys, send, mods, requestEdit);
const board = bindBoard(
  view,
  plane,
  () => {
    if (gesture?.touch) cancelGesture();
    active.mirror?.resetPointer();
  },
  (toggled) => {
    if (!board.enabled && multiple) setMultiple(false);
    if (!toggled && multiple) layout.cameraChanged();
    if (toggled) fit();
    positionKeys();
  },
  () => layout.center(),
);
const layout = bindLayout(plane, board, {
  windows: () => [...tabs.keys()].map((id) => tiles.get(id)).filter(Boolean),
  active: () => active,
  key: () => tabsKey,
  fit,
  focus: focusTile,
  sizeTile,
});
const clipPanel = $("#clipPanel"),
  draft = $("#draft");
const editButtons = [...clipPanel.querySelectorAll("[data-edit]")];
const actionNames = {
  copy: "复制",
  cut: "剪切",
  paste: "粘贴",
  selectAll: "全选",
  undo: "撤销",
  redo: "重做",
  insert: "插入文本",
};
let clipId = 0,
  clipTimer,
  editSerial = 0,
  pendingEdit,
  pendingFocus,
  feedbackTimer;
function feedback(message) {
  clearTimeout(feedbackTimer);
  $("#editStatus").textContent = message;
  $("#editStatus").hidden = !message;
  if (message) feedbackTimer = setTimeout(() => feedback(""), 3500);
}
function canEdit(op) {
  if (!live || pausedAt || awaiting || pendingEdit || pendingFocus)
    return false;
  if (active.canEdit) return allowedEdit(active.editor, op);
  if (
    mode === "dom" &&
    !active.editorFocused &&
    !["selectAll", "copy"].includes(op)
  )
    return false;
  return op === "insert" || active.canClipboard;
}
function clipHint() {
  const state = active.editor;
  const kind = state?.protected
    ? "密码框"
    : {
        input: "单行输入框",
        textarea: "多行输入框",
        contenteditable: "富文本编辑区",
        monaco: "代码编辑器",
        terminal: "终端",
        document: "页面文本",
      }[state?.kind];
  $("#clipTarget").textContent =
    route.appName +
    " · " +
    (kind || (active.editorFocused ? "输入框" : "未确认焦点")) +
    (state && !state.writable && state.kind !== "document" ? "（只读）" : "");
  $("#clipSelection").textContent =
    !state || state.protected
      ? ""
      : state.kind === "terminal"
        ? "请在终端画面中确认选区"
        : state.selected
          ? "已选中 " + state.selected + " 个字符"
          : "未选择文本";
  for (const b of editButtons) b.disabled = !canEdit(b.dataset.edit);
  $("#clipHint").textContent = pendingFocus
    ? "正在确认远端焦点…"
    : pendingEdit
      ? "正在等待远端响应…"
      : !active.canClipboard
        ? "升级被控端后可查看剪贴板。"
        : mode === "frames"
          ? "请先在远端选中文字或点选输入位置。画面流无法确认编辑结果。"
          : !active.canEdit
            ? "旧客户端无法确认选区和操作结果，请检查远端画面。"
            : state?.kind === "terminal"
              ? "复制前请先在终端选中文字。粘贴多行内容可能直接执行命令。"
              : state?.writable
                ? "粘贴使用这台 Mac 的系统剪贴板，会替换当前选区。"
                : "请在远端选中文字，或先点击可编辑的输入框。";
}
function refreshActions() {
  if (clipPanel.matches(":popover-open")) clipHint();
  form.querySelector('[type="submit"]').disabled = !!pendingEdit;
}
function cancelFocus() {
  clearTimeout(pendingFocus?.timer);
  pendingFocus = null;
}
function resetEdits() {
  cancelFocus();
  clearTimeout(pendingEdit?.timer);
  pendingEdit = null;
  feedback("");
  refreshActions();
}
function awaitFocus(tap, target) {
  cancelFocus();
  pendingFocus = {
    tap,
    target,
    timer: setTimeout(() => {
      const waiting = pendingFocus?.waiting;
      cancelFocus();
      if (waiting) feedback("未确认远端焦点，请重新点击输入位置");
      refreshActions();
    }, 3500),
  };
  refreshActions();
}
function requestEdit(op, value) {
  if (
    !live ||
    pausedAt ||
    awaiting ||
    document.hidden ||
    $("#routes").open ||
    active.socket?.readyState !== 1 ||
    keyboard.isComposing()
  )
    return;
  if (gesture) return;
  if (pendingFocus) {
    pendingFocus.waiting ??= { op, value };
    return;
  }
  if (pendingEdit) {
    // Support a quick Select All then Copy without using the old range.
    if (pendingEdit.op === "selectAll" && ["copy", "cut", "paste"].includes(op))
      pendingEdit.next ??= op;
    else feedback("上一次编辑还在确认中");
    return;
  }
  if (!canEdit(op)) {
    feedback(
      ["copy", "cut"].includes(op)
        ? "请先在远端选中可复制的文字"
        : "请先点击可编辑的远端输入框",
    );
    return;
  }
  if (
    value &&
    new TextEncoder().encode(JSON.stringify(value)).length > 130800
  ) {
    feedback("文本过长，请分段插入");
    return;
  }
  if (!active.canEdit) {
    if (op === "insert") send({ type: "text", text: value });
    else
      for (const type of ["keyDown", "keyUp"]) send({ type, ...shortcut(op) });
    feedback(
      op === "insert"
        ? "已发送，无法确认插入结果，草稿已保留"
        : "已发送" + actionNames[op] + "指令，请检查远端",
    );
    return;
  }
  const { id: target, revision } = active.editor;
  const id = ++editSerial;
  const message = { type: "edit", id, op, target, revision, text: value };
  pendingEdit = {
    id,
    op,
    value,
    target,
    timer: setTimeout(() => finishEdit({ id, status: "unconfirmed" }), 6000),
  };
  refreshActions();
  send(message);
}
function finishEdit({ id, status }) {
  if (!pendingEdit || pendingEdit.id !== id) return;
  const { op, value, next, target, timer } = pendingEdit;
  clearTimeout(timer);
  pendingEdit = null;
  refreshActions();
  if (op === "insert" && status === "inserted") {
    if (draft.value === value) {
      draft.value = "";
      keys.focus({ preventScroll: true });
    }
    feedback("已插入远端输入框");
  } else if (
    status === "selected" &&
    next &&
    !pendingFocus &&
    target === active.editor?.id
  )
    requestEdit(next);
  else if (status === "stale") feedback("焦点或选区已变化，操作已取消");
  else if (status === "changed" || status === "selected")
    feedback("远端已" + actionNames[op]);
  else if (status === "dispatched")
    feedback("已向远端应用发送" + actionNames[op] + "操作");
  else
    feedback(
      op === "insert"
        ? "未确认插入结果，草稿已保留，请检查远端"
        : "未确认" + actionNames[op] + "结果，请检查远端",
    );
}
function syncEditing(packet) {
  if (packet.editResult) finishEdit(packet.editResult);
  if (pendingFocus && packet.touchId === pendingFocus.tap) {
    const { target, waiting } = pendingFocus;
    cancelFocus();
    if (waiting) {
      if (target && target !== active.editor?.id)
        feedback("远端焦点已变化，操作已取消");
      else if (waiting.value === undefined || waiting.value === draft.value)
        requestEdit(waiting.op, waiting.value);
    }
  }
  if (clipPanel.matches(":popover-open")) clipHint();
}
function placeClip() {
  const rect = $("#clipboard").getBoundingClientRect();
  clipPanel.style.top = rect.bottom + 7 + "px";
  clipPanel.style.right =
    Math.max(8, Math.min(innerWidth - 318, innerWidth - rect.right - 20)) +
    "px";
  clipPanel.style.maxHeight =
    Math.max(80, innerHeight - rect.bottom - 16) + "px";
}
clipPanel.addEventListener("beforetoggle", (e) => {
  const open = e.newState === "open";
  $("#clipboard").setAttribute("aria-expanded", open);
  clearTimeout(clipTimer);
  clipId++;
  $("#localStatus").textContent = "";
  $("#clipText").hidden =
    $("#clipLocal").disabled =
    $("#clipDraft").disabled =
      true;
  $("#clipText").textContent = "";
  if (!open) return;
  placeClip();
  $("#clipHost").textContent = route.deviceName;
  $("#readClip").textContent = "查看最新文本";
  $("#readClip").disabled = !active.canClipboard;
  clipHint();
});
window.addEventListener("resize", () => {
  if (clipPanel.matches(":popover-open")) placeClip();
});
$("#readClip").onclick = () => {
  const id = ++clipId;
  $("#localStatus").textContent = "";
  $("#readClip").disabled =
    $("#clipLocal").disabled =
    $("#clipDraft").disabled =
      true;
  $("#clipText").hidden = false;
  $("#clipText").textContent = "正在读取…";
  send({ type: "clipboard", id });
  clipTimer = setTimeout(() => showClip({ id, error: "failed" }), 6500);
};
function showClip({ id, text, error }) {
  if (clipId !== id || !clipPanel.matches(":popover-open")) return;
  clipId++;
  clearTimeout(clipTimer);
  $("#readClip").disabled = false;
  $("#readClip").textContent = "刷新文本";
  clipHint();
  $("#clipLocal").disabled = $("#clipDraft").disabled = !!error || !text;
  $("#clipText").textContent =
    error === "large"
      ? "文本过长，请直接粘贴到远端。"
      : error
        ? "读取失败，请检查 Mac 剪贴板访问权限。"
        : text || "剪贴板中没有可预览的文本。";
}
$("#clipDraft").onclick = () => {
  const draft = $("#draft"),
    value = $("#clipText").textContent;
  if (
    draft.value.length +
      value.length -
      (draft.selectionEnd - draft.selectionStart) >
    draft.maxLength
  ) {
    $("#clipHint").textContent = "超出草稿长度限制，未插入文本。";
    return;
  }
  draft.setRangeText(value, draft.selectionStart, draft.selectionEnd, "end");
  clipPanel.hidePopover();
  form.hidden = false;
  $("#keyboard").setAttribute("aria-pressed", "true");
  draft.focus();
};
$("#clipLocal").onclick = async () => {
  const id = clipId;
  try {
    await navigator.clipboard.writeText($("#clipText").textContent);
    if (id === clipId) $("#localStatus").textContent = "已复制到本机";
  } catch {
    if (id === clipId)
      $("#localStatus").textContent =
        "无法写入本机剪贴板，请手动选择上方文本复制。";
  }
};
for (const button of editButtons) {
  button.onclick = (event) => {
    requestEdit(button.dataset.edit);
    clipPanel.hidePopover();
    if (event.pointerType !== "touch") restore();
  };
}
function positionKeys(x, y) {
  if (keyboard.isComposing()) return;
  if (x == null) {
    const caret = active.node.querySelector(".caret");
    if (mode !== "dom" || caret.hidden || document.activeElement !== keys)
      return;
    ({ left: x, top: y } = caret.getBoundingClientRect());
  }
  keys.style.left =
    Math.max(4, Math.min(x - 6, innerWidth - keys.offsetWidth - 4)) + "px";
  keys.style.top =
    Math.max(4, Math.min(y - 5, innerHeight - keys.offsetHeight - 4)) + "px";
}
view.addEventListener("scroll", () => positionKeys());
const clamp = (x) => Math.max(0, Math.min(1, x));
function point(e) {
  const r = active.surface.getBoundingClientRect();
  return {
    x: clamp((e.clientX - r.left) / r.width),
    y: clamp((e.clientY - r.top) / r.height),
    modifiers: mods(e),
  };
}
function mouse(type, e, button = "none", buttons = 0, clickCount = 0, touchId) {
  const location = point(e);
  if (type === "mouseMoved" && !pausedAt && !awaiting)
    active.mirror?.hover(location);
  send({ type, ...location, button, buttons, clickCount, touchId });
}
function cancelGesture() {
  if (!gesture) return;
  clearTimeout(gesture.hold);
  if (gesture.draggingText && active.socket?.readyState === 1) {
    active.socket.send(
      JSON.stringify({
        type: "mouseReleased",
        ...gesture.last,
        button: "left",
        buttons: 0,
        clickCount: 1,
      }),
    );
  }
  active.surface.classList.remove("selecting");
  gesture = null;
}
input.oncontextmenu = (e) => e.preventDefault();
input.onpointerdown = (e) => {
  if (!e.isPrimary || !live || pausedAt || awaiting) return;
  e.preventDefault();
  active.surface.setPointerCapture(e.pointerId);
  const touch = e.pointerType === "touch";
  const button = ["left", "middle", "right"][e.button] || "left";
  const count =
    click &&
    click.button === button &&
    e.timeStamp - click.t < 400 &&
    Math.hypot(e.clientX - click.x, e.clientY - click.y) < 5
      ? (click.count % 3) + 1
      : 1;
  cancelFocus();
  gesture = { touch, button, count, x: e.clientX, y: e.clientY };
  if (touch && active.mirror?.selectable(point(e))) {
    const press = gesture;
    press.hold = setTimeout(() => {
      if (gesture !== press || press.drag || !live || document.hidden) return;
      keys.blur();
      press.selecting = true;
      active.surface.classList.add("selecting");
      feedback("拖动选择文字，松开选择词语");
    }, 450);
  }
  if (!touch) {
    if (keyboard.isTouch() || keyboard.isComposing()) keys.blur();
    positionKeys(e.clientX, e.clientY);
    keys.focus({ preventScroll: true });
    mouse("mousePressed", e, button, e.buttons, count);
  }
};
input.onpointerleave = (e) => {
  if (e.isPrimary && e.pointerType !== "touch" && !gesture) {
    active.mirror?.hover(null);
    send({ type: "leave" });
  }
};
input.onpointermove = (e) => {
  if (!e.isPrimary) return;
  if (e.pointerType !== "touch")
    return mouse("mouseMoved", e, gesture?.button, e.buttons);
  if (!gesture) return;
  const dx = gesture.x - e.clientX,
    dy = gesture.y - e.clientY;
  if (!gesture.drag && Math.hypot(dx, dy) < 5) return;
  gesture.drag = true;
  clearTimeout(gesture.hold);
  if (gesture.selecting) {
    if (!gesture.draggingText) {
      gesture.draggingText = true;
      mouse(
        "mousePressed",
        { clientX: gesture.x, clientY: gesture.y },
        "left",
        1,
        1,
      );
    }
    gesture.last = point(e);
    return mouse("mouseMoved", e, "left", 1, 1);
  }
  if (actual && !board.enabled) view.scrollBy(dx, dy);
  else
    wheel(
      e,
      (dx * active.width) / active.surface.clientWidth,
      (dy * active.height) / active.surface.clientHeight,
    );
  gesture.x = e.clientX;
  gesture.y = e.clientY;
};
input.onpointerup = input.onpointercancel = (e) => {
  if (!e.isPrimary || !gesture) return;
  if (gesture.touch && e.type === "pointercancel") return cancelGesture();
  const { touch, button, count, drag, selecting, draggingText } = gesture;
  clearTimeout(gesture.hold);
  gesture = null;
  active.surface.classList.remove("selecting");
  if (touch && drag && !selecting) return;
  let editor, tap;
  if (active.canEdit && button === "left") {
    tap = ++nextTap;
    awaitFocus(tap, active.mirror?.editor(point(e))?.id);
  }
  if (selecting) {
    if (!draggingText) mouse("mousePressed", e, "left", 1, 2);
    mouse("mouseReleased", e, "left", 0, draggingText ? 1 : 2, tap);
    click = null;
    feedback("可通过工具栏的剪贴板操作选区");
    return;
  }
  if (touch) {
    if (mode === "frames") positionKeys(e.clientX, e.clientY);
    else if (form.hidden && live && !pausedAt && !awaiting) {
      editor = active.mirror?.editor(point(e));
      if (!editor || keyboard.isComposing()) keys.blur();
      if (editor && active.canConfirmTouch && !tap) tap = ++nextTap;
    }
    mouse("mousePressed", e, button, 1, count);
  }
  mouse("mouseReleased", e, button, 0, count, tap);
  // Keep focus in the trusted tap, after computing both remote coordinates.
  // Waiting for a network round trip can lose mobile keyboard activation.
  if (editor) {
    positionKeys(e.clientX, e.clientY);
    keyboard.focusTouch(editor, tap);
  }
  click = { button, count, t: e.timeStamp, x: e.clientX, y: e.clientY };
};
function wheel(e, deltaX, deltaY) {
  const location = point(e);
  if (live && !pausedAt && !awaiting && !$("#routes").open)
    active.mirror?.scroll(location, deltaX, deltaY, roundTrip);
  send({ type: "mouseWheel", ...location, deltaX, deltaY });
}
input.onwheel = (e) => {
  if (actual && !board.enabled && e.altKey) return;
  e.preventDefault();
  const unit =
    e.deltaMode === 1
      ? 16
      : e.deltaMode === 2
        ? active.height
        : active.width / active.surface.clientWidth;
  wheel(e, e.deltaX * unit, e.deltaY * unit);
};
Object.assign(active.surface, input);
let draftComposing = false;
$("#draft").oncompositionstart = () => (draftComposing = true);
$("#draft").oncompositionend = () => (draftComposing = false);
form.onsubmit = (e) => {
  e.preventDefault();
  if (!live || awaiting || pausedAt) return;
  if (
    draftComposing ||
    document.hidden ||
    $("#routes").open ||
    active.socket?.readyState !== 1
  )
    return;
  if (draft.value) requestEdit("insert", draft.value);
};
for (const [selector, key, vk] of [
  ["#enter", "Enter", 13],
  ["#escape", "Escape", 27],
]) {
  $(selector).onclick = () => {
    for (const type of ["keyDown", "keyUp"])
      send({ type, key, code: key, vk, modifiers: 0 });
    keys.focus({ preventScroll: true });
  };
}

window.addEventListener("load", () => choose());
