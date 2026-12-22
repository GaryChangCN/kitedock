import "./activity.js";
import { bindBoard } from "./board.js";
import { savedTabs, restoreTabs, tabId } from "./workspace.js";
import { applications } from "./apps.js";
import { picker, symbol } from "./picker.js";
import { latency } from "./latency.js";
import { bindKeyboard } from "./keyboard.js";
import { mirrorDOM } from "./dom.js";
import { domDecoder } from "./images.js";
import { renderer, restoreFrame } from "./renderer.js";
const $ = (s) => document.querySelector(s);
const canvas = $("canvas"),
  view = $("#viewport"),
  keys = $("#keys"),
  form = $("form");
const display = renderer(canvas);
const surface = $("#surface"),
  frame = $("iframe");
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
let mode, route, mirror;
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
    if (socket === ws && live) connect(0, true);
  },
);
const profileButton = $("#profile"),
  accountMenu = $("#accountMenu");
// One stylesheet for the current account and desktop, in this page only.
let profileKey, profileRequest, lastStyle;
function showProfile({ name = "", username = "" } = {}) {
  const label = name || username || "Microsoft 账号";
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
function tabStorage(key) {
  return key ? "mirror.tabs.user." + key : "mirror.tabs.local";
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
      choose();
      const remaining = [...tabs.values()];
      const neighbor = remaining[index] ?? remaining.at(-1);
      if (neighbor) jump(neighbor, true);
    };
    row.append(select, remove);
    list.append(row);
  }
  revealActiveTab();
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
    launch({ ...tab, deviceName: host.label }, automatic);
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
  switching?.abort();
  route = null;
  renderTabs();
  document.body.classList.add("choosing");
  $("section").hidden = true;
  setFolded(false);
  openPicker(null, message);
}
function launch(next, automatic = false) {
  closePicker();
  switching?.abort();
  route = next;
  tabs.set(tabId(next), next);
  rememberTabs();
  mode = route.mode;
  document.body.classList.remove("choosing");
  renderTabs();
  $("#switch").title = route.deviceName + " · " + route.appName + " · 切换连接";
  $("#stream").textContent = route.streamName;
  $(".channel-mark path").setAttribute(
    "d",
    mode === "dom" ? "M3 9h18M9 9v11" : "m10 9 5 3-5 3Z",
  );
  setFolded(saved(toolbarKey, "open") === "folded");
  connect(0, automatic);
}
$("#add").onclick = $("#switch").onclick = () => {
  switching?.abort();
  openPicker(route);
};
let socket,
  retryTimer,
  live = false,
  actual = false,
  width,
  height,
  gesture,
  click,
  deadline,
  idleTimer,
  pausedAt = 0,
  serial = 0,
  awaiting = 0,
  canPause = false,
  refocus = false;
function send(message) {
  if (
    !$("#routes").open &&
    !document.hidden &&
    !pausedAt &&
    !awaiting &&
    live &&
    socket?.readyState === WebSocket.OPEN
  )
    socket.send(JSON.stringify(message));
}
function fit() {
  if (!width || !height || document.body.classList.contains("choosing")) return;
  const pad = parseFloat(getComputedStyle(view).padding) * 2;
  const scale =
    actual && !board.enabled
      ? 1
      : Math.min(
          (view.clientWidth - pad) / width,
          (view.clientHeight - pad) / height,
        );
  surface.style.width = Math.round(width * scale) + "px";
  surface.style.height = Math.round(height * scale) + "px";
  frame.style.width = width + "px";
  frame.style.height = height + "px";
  frame.style.transform =
    "scale(" +
    Math.round(width * scale) / width +
    "," +
    Math.round(height * scale) / height +
    ")";
}
new ResizeObserver(fit).observe(view);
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
const steps = [67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
let canZoom = false,
  remoteZoom = 100,
  zoomTimer;
function labelZoom() {
  $("#resolution").textContent = live ? width + " × " + height : "";
  $("#normal").textContent = remoteZoom + "%";
  $("#normal").setAttribute(
    "aria-label",
    "远端缩放 " + remoteZoom + "%，点击还原",
  );
  const locked = !canZoom || !live || !!zoomTimer || !!awaiting;
  $("#smaller").disabled = locked || remoteZoom === steps[0];
  $("#larger").disabled = locked || remoteZoom === steps.at(-1);
  $("#normal").disabled = locked || remoteZoom === 100;
  $("#toolNote").textContent =
    !canZoom && live
      ? applications.get(route?.app)?.native
        ? "此应用仅支持本地显示缩放"
        : "升级桌面客户端后可用"
      : "";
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
    labelZoom();
    placeTools();
  }
});
window.addEventListener("resize", () => {
  if (tools.matches(":popover-open")) placeTools();
});
function changeZoom(step) {
  if (!canZoom || zoomTimer || !live || pausedAt || awaiting) return;
  const percent = step ? steps[steps.indexOf(remoteZoom) + step] : 100;
  if (!percent || percent === remoteZoom) return;
  send({ type: "zoom", percent });
  zoomTimer = setTimeout(() => {
    zoomTimer = null;
    labelZoom();
    $("#toolNote").textContent = "未收到响应，请刷新画面";
  }, 3500);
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
  surface.hidden = !live;
  canvas.hidden = !live || mode !== "frames";
  frame.hidden = !live || mode !== "dom";
  if (live) {
    clearTimeout(deadline);
    if (socket && !document.hidden) meter.start(socket);
  }
  if (!live) {
    tools.hidePopover();
    clipPanel.hidePopover();
    canClipboard = editorFocused = false;
    if (board.enabled) board.close();
    clearTimeout(zoomTimer);
    zoomTimer = null;
    canZoom = false;
    remoteZoom = 100;
    gesture = click = null;
    keyboard.reset();
    form.hidden = true;
    $("#keyboard").setAttribute("aria-pressed", "false");
    keys.blur();
    display.clear();
    mirror?.clear();
    mirror = null;
  }
}
let autoResume = false;
function suspend() {
  if (!socket || pausedAt) return;
  meter.stop();
  tools.hidePopover();
  clipPanel.hidePopover();
  board.cancel();
  mirror?.resetPointer();
  refocus = document.activeElement === keys;
  keyboard.reset();
  keys.blur();
  gesture = click = null;
  if (live && canPause && socket.readyState === WebSocket.OPEN) {
    clearTimeout(deadline);
    awaiting = 0;
    pausedAt = Date.now();
    socket.send('{"type":"pause"}');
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
  clearTimeout(idleTimer);
  if (socket?.readyState !== WebSocket.OPEN || Date.now() - pausedAt >= 90000)
    return coldResume();
  pausedAt = 0;
  awaiting = ++serial;
  $("#state").textContent = "同步中";
  document.body.classList.add("syncing");
  socket.send(JSON.stringify({ type: "resume", serial }));
  deadline = setTimeout(coldResume, 4000);
});
window.addEventListener("pagehide", () => {
  lastStyle = null;
  if (!socket) return;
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
  meter.stop();
  autoResume = false;
  clearTimeout(retryTimer);
  clearTimeout(deadline);
  clearTimeout(idleTimer);
  document.body.classList.remove("syncing");
  canPause = false;
  pausedAt = awaiting = 0;
  socket?.close();
  socket = null;
  status("已断开", "已断开画面与输入");
}
// A hidden or temporarily offline tab must not take control back from another viewer.
const viewerId = crypto.randomUUID();
function connect(attempt = 0, recovering = false) {
  if (!route) return;
  disconnect();
  if (document.hidden) {
    autoResume = true;
    return;
  }
  $("#quality").hidden = true;
  status("连接中", "正在连接 " + route.appName, "正在连接中继服务器…", true);
  const end = Date.now() + 90000;
  function progress(message, failure) {
    if (live || socket !== ws) return;
    $("section p").textContent = message;
    clearTimeout(deadline);
    deadline = setTimeout(
      () => {
        if (!live && socket === ws) choose(failure);
      },
      Math.min(20000, end - Date.now()),
    );
  }
  const target = route.host + "/" + route.app;
  if (selected !== target) {
    if (selected) drafts.set(selected, $("#draft").value);
    selected = target;
    $("#draft").value = drafts.get(target) || "";
  }
  if (lastStyle?.target !== target) lastStyle = null;
  const cached = lastStyle;
  const path = "/mirror/" + target + "/" + mode;
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const modern = mode === "frames" || typeof DecompressionStream === "function";
  const protocols = modern
    ? mode === "dom"
      ? ["kitedock.v2", "kitedock.dom.v3", "kitedock.dom.v4"]
      : ["kitedock.v2"]
    : [];
  protocols.push(
    (recovering ? "kitedock.resume." : "kitedock.viewer.") + viewerId,
  );
  const ws = (socket = new WebSocket(
    protocol + "//" + location.host + path,
    protocols,
  ));
  progress("正在连接中继服务器…", "中继连接超时，请检查网络后重试。");
  ws.onopen = () => {
    if (ws !== socket) return;
    if (cached && ws.protocol === "kitedock.dom.v4")
      ws.send("dom:css:" + cached.digest);
    progress(
      "中继已连接，等待被控电脑响应…",
      "等待被控电脑超时，请确认客户端仍在共享。",
    );
  };
  ws.binaryType = "arraybuffer";
  let meta,
    previous,
    drawn = 0,
    ordered = Promise.resolve();
  let lastReceipt = -Infinity;
  const decode = domDecoder((received, total) => {
    if (socket !== ws || ws.readyState !== 1 || live) return;
    const now = performance.now();
    if (
      ws.protocol === "kitedock.dom.v4" &&
      (now - lastReceipt >= 1000 || received === total)
    ) {
      ws.send("dom:progress");
      lastReceipt = now;
    }
    progress(
      received === total
        ? "首帧已收到，正在还原页面…"
        : "正在接收 DOM 首帧 · " +
            Math.floor((received / total) * 100) +
            "%（" +
            Math.ceil(total / 1024) +
            " KB）",
      received === total
        ? "DOM 首帧解压超时，请重试或切换到画面流。"
        : "DOM 首帧接收超时，请检查网络或切换到画面流。",
    );
  });
  ws.onmessage = ({ data }) => {
    if (socket !== ws) return;
    meter.activity();
    if (mode === "dom") {
      ordered = ordered
        .then(async () => {
          if (socket !== ws) return;
          const packet = await decode(data);
          if (socket !== ws || !packet) return;
          if (packet instanceof ArrayBuffer) mirror?.image(packet);
          else await receive(packet);
        })
        .catch(() => ws.close(4012, "Invalid DOM stream"));
    } else {
      try {
        const packet = typeof data === "string" ? JSON.parse(data) : data;
        receive(packet).catch(() => ws.close(4011, "Invalid frame stream"));
      } catch {
        ws.close(4011, "Invalid frame metadata");
      }
    }
  };
  async function receive(packet) {
    if (!(packet instanceof ArrayBuffer)) {
      if (packet.type === "desktopReady") {
        progress(
          "被控电脑已响应，等待应用首帧…",
          "应用未返回首帧，请检查应用窗口或切换到画面流。",
        );
        return;
      }
      if (packet.type === "clipboard") return showClip(packet);
      if (packet.type === "quality") {
        if (
          $("#quality").hidden &&
          packet.quality === "balanced" &&
          qualityPreference !== "balanced"
        ) {
          ws.send(
            JSON.stringify({ type: "quality", quality: qualityPreference }),
          );
        }
        $("#quality").hidden = false;
        for (const button of qualityOptions)
          button.setAttribute(
            "aria-pressed",
            button.dataset.quality === packet.quality,
          );
        return;
      }
      if (packet.type === "zoom") {
        clearTimeout(zoomTimer);
        zoomTimer = null;
        if (steps.includes(packet.percent)) remoteZoom = packet.percent;
        labelZoom();
        if (packet.failed) $("#toolNote").textContent = "此应用暂不支持缩放";
        return;
      }
      if (packet.type === "pong") return meter.pong(packet.id);
      if (packet.type === "dom") {
        const resized = width !== packet.width || height !== packet.height;
        width = packet.width;
        height = packet.height;
        if (!live || resized) fit();
        try {
          if (packet.root) {
            if (
              ws.protocol === "kitedock.dom.v4" &&
              typeof packet.cssDigest === "string" &&
              /^[\w-]{43}$/.test(packet.cssDigest)
            ) {
              if (packet.css === undefined) {
                if (!cached || packet.cssDigest !== cached.digest)
                  throw Error("Missing snapshot styles");
                packet.css = cached.css;
              }
              if (typeof packet.css === "string" && profileKey)
                lastStyle = {
                  target,
                  digest: packet.cssDigest,
                  css: packet.css,
                };
            }
            progress(
              "首帧已解压，正在绘制桌面…",
              "DOM 绘制超时，请重试或切换到画面流。",
            );
            mirror?.clear();
            canPause = packet.canPause === true;
            canClipboard = packet.canClipboard === true;
            canZoom = packet.canZoom === true;
            mirror = mirrorDOM(frame);
            canConfirmTouch = packet.canConfirmTouch === true;
            ws.send('{"type":"images","version":1,"previews":1}');
          }
          mirror.apply(packet);
          if (packet.focused !== undefined) {
            editorFocused = !!mirror.focusedEditor(packet.focused);
            if (clipPanel.matches(":popover-open")) clipHint();
          }
          if (packet.touchId && keyboard.isTouch())
            keyboard.confirmTouch(
              packet.touchId,
              mirror.focusedEditor(packet.focused),
            );
          if (!live) status("实时");
          if (awaiting && packet.resumed === awaiting) {
            clearTimeout(deadline);
            awaiting = 0;
            document.body.classList.remove("syncing");
            $("#state").textContent = "实时";
            meter.start(ws);
            if (refocus && !$("#routes").open)
              keys.focus({ preventScroll: true });
          }
          positionKeys();
        } catch {
          ws.close(4012, "Unable to render DOM");
        }
        if (resized) labelZoom();
        return;
      }
      if (packet.width && packet.height) {
        meta = packet;
        canZoom = !!meta.seq && meta.canZoom !== false;
        canClipboard = meta.canClipboard === true;
      }
      return;
    }
    const { seq, reuse, width: w, height: h, premultiplied: stream } = meta;
    let bitmap;
    try {
      previous = restoreFrame(packet, previous, reuse);
      bitmap = await createImageBitmap(
        new Blob([previous], {
          type: previous[0] === 0x52 ? "image/webp" : "image/png",
        }),
        {
          premultiplyAlpha: stream ? "none" : "premultiply",
        },
      );
      if (ws !== socket || (seq && seq <= drawn)) return;
      if (seq) drawn = seq;
      if (!live || w !== width || h !== height) {
        width = w;
        height = h;
        fit();
        labelZoom();
      }
      if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
      }
      display.draw(bitmap, stream);
      if (!live) status("实时");
    } catch {
      ws.close(4011, "Frame unavailable");
    } finally {
      bitmap?.close();
      if (ws === socket && ws.readyState === 1)
        ws.send(JSON.stringify({ type: "ack", seq }));
    }
  }
  ws.onclose = (e) => {
    if (ws !== socket) return;
    if (e.code === 4004 || e.code === 4003) return location.replace("/");
    if (e.code === 1006)
      fetch("/api/devices", { signal: AbortSignal.timeout(5000) })
        .then((r) => {
          if (r.status === 401 && !socket && route && tabId(route) === target)
            location.replace("/");
        })
        .catch(() => {});
    if (e.code === 4001)
      return choose("另一页面正在控制这个应用。如需切回，请选择「接管控制」。");
    if (e.code === 4013)
      return choose("被控电脑已上线，但画面连接超时。请检查被控端网络后重试。");
    if (!live && e.code === 4012 && mode === "dom")
      return choose("无法采集或还原 DOM 首帧，请重试或改用画面流。");
    const failedBeforeFrame = !live;
    const native = applications.get(route.app)?.native;
    if (failedBeforeFrame && !document.hidden && attempt >= 2) {
      if (native && e.code === 4010)
        return choose(
          "无法读取 " +
            route.appName +
            "。请检查 Mac 上的可见窗口、屏幕录制和辅助功能权限。",
        );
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
      native && e.code === 4010
        ? "请保持一个主窗口可见，并确认终端有屏幕录制和辅助功能权限。3 秒后自动重试。"
        : e.code === 4012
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
  };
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
let canConfirmTouch = false,
  nextTap = 0;
const keyboard = bindKeyboard(keys, send, mods);
const board = bindBoard(
  view,
  surface,
  () => {
    if (gesture?.touch) gesture = null;
    mirror?.resetPointer();
  },
  (toggled) => {
    if (toggled) fit();
    positionKeys();
  },
);
const clipPanel = $("#clipPanel");
let canClipboard = false,
  editorFocused = false,
  clipId = 0,
  clipTimer;
function clipHint() {
  const unfocused = mode === "dom" && !editorFocused;
  $("#remotePaste").disabled = !canClipboard || unfocused;
  $("#clipHint").textContent = !canClipboard
    ? "请升级 Mac 上的 KiteDock 客户端后重试。"
    : unfocused
      ? "未检测到远端输入框。请先点选输入框，或查看最新文本后插入草稿。"
      : editorFocused
        ? "将粘贴到当前远端输入框。查看文本会读取这台 Mac 的系统剪贴板。"
        : "先点击远端输入框再粘贴，或查看这台 Mac 的剪贴板文本后插入草稿。";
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
  $("#clipText").hidden = $("#clipDraft").disabled = true;
  $("#clipText").textContent = "";
  if (!open) return;
  placeClip();
  $("#clipHost").textContent = route.deviceName;
  $("#readClip").textContent = "查看最新文本";
  $("#readClip").disabled = $("#remoteCopy").disabled = !canClipboard;
  clipHint();
});
window.addEventListener("resize", () => {
  if (clipPanel.matches(":popover-open")) placeClip();
});
$("#readClip").onclick = () => {
  const id = ++clipId;
  $("#readClip").disabled = $("#clipDraft").disabled = true;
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
  $("#clipDraft").disabled = !!error || !text;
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
for (const [selector, code] of [
  ["#remoteCopy", "KeyC"],
  ["#remotePaste", "KeyV"],
]) {
  $(selector).onclick = () => {
    keyboard.edit(code);
    clipPanel.hidePopover();
    restore();
  };
}
function positionKeys(x, y) {
  if (keyboard.isComposing()) return;
  if (x == null) {
    const caret = $("#caret");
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
  const r = surface.getBoundingClientRect();
  return {
    x: clamp((e.clientX - r.left) / r.width),
    y: clamp((e.clientY - r.top) / r.height),
    modifiers: mods(e),
  };
}
function mouse(type, e, button = "none", buttons = 0, clickCount = 0, touchId) {
  const location = point(e);
  if (type === "mouseMoved" && !pausedAt && !awaiting) mirror?.hover(location);
  send({ type, ...location, button, buttons, clickCount, touchId });
}
surface.oncontextmenu = (e) => e.preventDefault();
surface.onpointerdown = (e) => {
  if (!e.isPrimary || !live || pausedAt || awaiting) return;
  e.preventDefault();
  surface.setPointerCapture(e.pointerId);
  const touch = e.pointerType === "touch";
  const button = ["left", "middle", "right"][e.button] || "left";
  const count =
    click &&
    click.button === button &&
    e.timeStamp - click.t < 400 &&
    Math.hypot(e.clientX - click.x, e.clientY - click.y) < 5
      ? (click.count % 3) + 1
      : 1;
  gesture = { touch, button, count, x: e.clientX, y: e.clientY };
  if (!touch) {
    if (keyboard.isTouch() || keyboard.isComposing()) keys.blur();
    positionKeys(e.clientX, e.clientY);
    keys.focus({ preventScroll: true });
    mouse("mousePressed", e, button, e.buttons, count);
  }
};
surface.onpointerleave = (e) => {
  if (e.isPrimary && e.pointerType !== "touch" && !gesture) {
    mirror?.hover(null);
    send({ type: "leave" });
  }
};
surface.onpointermove = (e) => {
  if (!e.isPrimary) return;
  if (e.pointerType !== "touch")
    return mouse("mouseMoved", e, gesture?.button, e.buttons);
  if (!gesture) return;
  const dx = gesture.x - e.clientX,
    dy = gesture.y - e.clientY;
  if (!gesture.drag && Math.hypot(dx, dy) < 5) return;
  gesture.drag = true;
  if (actual && !board.enabled) view.scrollBy(dx, dy);
  else
    wheel(
      e,
      (dx * width) / surface.clientWidth,
      (dy * height) / surface.clientHeight,
    );
  gesture.x = e.clientX;
  gesture.y = e.clientY;
};
surface.onpointerup = surface.onpointercancel = (e) => {
  if (!e.isPrimary || !gesture) return;
  const { touch, button, count, drag } = gesture;
  gesture = null;
  if (touch && (drag || e.type === "pointercancel")) return;
  let editor, tap;
  if (touch) {
    if (mode === "frames") positionKeys(e.clientX, e.clientY);
    else if (form.hidden && live && !pausedAt && !awaiting) {
      editor = mirror?.editor(point(e));
      if (!editor || keyboard.isComposing()) keys.blur();
      if (editor && canConfirmTouch) tap = ++nextTap;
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
    mirror?.scroll(location, deltaX, deltaY, roundTrip);
  send({ type: "mouseWheel", ...location, deltaX, deltaY });
}
surface.onwheel = (e) => {
  if (actual && !board.enabled && e.altKey) return;
  e.preventDefault();
  const unit =
    e.deltaMode === 1
      ? 16
      : e.deltaMode === 2
        ? height
        : width / surface.clientWidth;
  wheel(e, e.deltaX * unit, e.deltaY * unit);
};
const text = (value) => {
  if (value) send({ type: "text", text: value });
};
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
    socket?.readyState !== 1
  )
    return;
  text($("#draft").value);
  $("#draft").value = "";
  keys.focus({ preventScroll: true });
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
