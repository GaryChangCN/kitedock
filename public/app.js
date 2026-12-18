import { picker, symbol } from "./picker.js";
import { latency } from "./latency.js";
import { bindKeyboard } from "./keyboard.js";
import { mirrorDOM } from "./dom.js";
import { renderer } from "./renderer.js";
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
let mode,
  route,
  mirror,
  reading = false;
const meter = latency((ms, timeout) => {
  for (const el of document.querySelectorAll(".rtt")) {
    el.textContent = ms == null ? (timeout ? "未测得" : "— ms") : ms + " ms";
    el.dataset.level =
      ms == null ? "unknown" : ms < 100 ? "fast" : ms < 250 ? "medium" : "slow";
    el.title = timeout
      ? "未收到心跳回复，请确认客户端版本"
      : "控制页经服务器到被控电脑的往返延迟，每 5 秒更新";
    $("#expand").title = "展开工具栏 · " + el.title;
  }
});
function selectText(enabled) {
  reading = enabled;
  $("#selectText").setAttribute("aria-pressed", enabled);
  $("#selectText").setAttribute(
    "aria-label",
    enabled ? "回到远程操作" : "本地选择文字，暂停远程操作",
  );
  surface.classList.toggle("reading", enabled);
  if (live) $("#state").textContent = enabled ? "仅选文字" : "实时";
  mirror?.select(enabled);
  if (enabled) {
    form.hidden = true;
    $("#keyboard").setAttribute("aria-pressed", "false");
    keys.blur();
  }
  $("#keyboard").disabled = enabled || !live;
}
$("#selectText").onclick = () => selectText(!reading);

const drafts = new Map();
let selected;
const { open: openPicker, close: closePicker } = picker({
  saved,
  save,
  launch,
  restore,
});
const tabs = new Map();
let switching;
const tabId = (tab) => tab.host + "/" + tab.app;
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
      tabs.delete(id);
      if (route === tab) choose();
      else renderTabs();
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
async function jump(tab) {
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
    const host = (await response.json()).find((d) => d.id === tab.host);
    if (controller.signal.aborted) return;
    const app = host?.apps.find((a) => a.id === tab.app);
    if (!app?.online || app.busy)
      return openPicker(
        route,
        app?.busy
          ? "另一页面正在控制这个应用。"
          : "此桌面暂时不可用，请检查设备和应用状态。",
        tab,
      );
    save("mirror.host", tab.host);
    save("mirror.app." + tab.host, tab.app);
    save("mirror.mode", tab.mode);
    launch({ ...tab, deviceName: host.label });
  } catch {
    if (!controller.signal.aborted)
      openPicker(route, "暂时无法确认设备状态，请刷新重试。", tab);
  } finally {
    item.classList.remove("loading");
  }
}
function restore() {
  if (live && !reading && form.hidden) keys.focus({ preventScroll: true });
}
function choose(message = "") {
  disconnect();
  switching?.abort();
  route = null;
  renderTabs();
  document.body.classList.add("choosing");
  $("section").hidden = true;
  setFolded(false);
  openPicker(null, message);
}
function launch(next) {
  closePicker();
  switching?.abort();
  route = next;
  tabs.set(tabId(next), next);
  mode = route.mode;
  document.body.classList.remove("choosing");
  $("#selectText").hidden = mode !== "dom";
  renderTabs();
  $("#switch").title = route.deviceName + " · " + route.appName + " · 切换连接";
  $("#stream").textContent = route.streamName;
  $(".channel-mark path").setAttribute(
    "d",
    mode === "dom" ? "M3 9h18M9 9v11" : "m10 9 5 3-5 3Z",
  );
  setFolded(saved(toolbarKey, "open") === "folded");
  connect();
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
    !reading &&
    live &&
    socket?.readyState === WebSocket.OPEN
  )
    socket.send(JSON.stringify(message));
}
function fit() {
  if (!width || !height || document.body.classList.contains("choosing")) return;
  const pad = parseFloat(getComputedStyle(view).padding) * 2;
  const scale = actual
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
    if (reading) selectText(false);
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
function labelZoom() {
  const label = actual ? "适配窗口" : "按原始大小显示";
  $("#zoom").setAttribute(
    "aria-label",
    live ? label + " · " + width + " × " + height : label,
  );
}
function status(name, title = "", description = "", spin = false) {
  live = !title;
  document.body.classList.toggle("live", live);
  $("#state").textContent = name;
  labelZoom();
  $("section").hidden = live;
  $("h2").textContent = title;
  $("p").textContent = description;
  $(".pulse").hidden = !spin;
  $("#retry").hidden = live;
  $("#again").hidden = live || spin;
  $("#switch").disabled = !live;
  $("#add").disabled = !live;
  $("#pause").disabled = !live;
  $("#selectText").disabled = !live;
  $("#keyboard").disabled = !live || reading;
  surface.hidden = !live;
  canvas.hidden = !live || mode !== "frames";
  frame.hidden = !live || mode !== "dom";
  if (live) {
    clearTimeout(deadline);
    if (socket && !document.hidden) meter.start(socket);
  }
  if (!live) {
    gesture = click = null;
    keyboard.reset();
    form.hidden = true;
    $("#keyboard").setAttribute("aria-pressed", "false");
    selectText(false);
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
  else connect();
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return suspend();
  if (autoResume) return connect();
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
  if (!socket) return;
  disconnect();
  autoResume = true;
});
window.addEventListener("pageshow", () => {
  if (autoResume && !document.hidden) connect();
});
$("#manage").onclick = () => location.assign("/devices.html");
$("#logout").onclick = async () => {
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
function connect() {
  if (!route) return;
  disconnect();
  if (document.hidden) {
    autoResume = true;
    return;
  }
  status("连接中", "正在连接 " + route.appName, "", true);
  deadline = setTimeout(
    () => choose("连接超时，请刷新设备列表或尝试另一通道。"),
    20000,
  );
  const target = route.host + "/" + route.app;
  if (selected !== target) {
    if (selected) drafts.set(selected, $("#draft").value);
    selected = target;
    $("#draft").value = drafts.get(target) || "";
  }
  const path = "/mirror/" + target + "/" + mode;
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = (socket = new WebSocket(protocol + "//" + location.host + path));
  if (mode === "dom") ws.binaryType = "arraybuffer";
  let premultiplied = false;
  ws.onmessage = async ({ data }) => {
    if (socket !== ws) return;
    if (typeof data === "string") {
      const packet = JSON.parse(data);
      if (packet.type === "pong") return meter.pong(packet.id);
      if (packet.type === "dom") {
        const resized = width !== packet.width || height !== packet.height;
        width = packet.width;
        height = packet.height;
        if (!live || resized) fit();
        try {
          if (packet.root) {
            mirror?.clear();
            canPause = packet.canPause === true;
            mirror = mirrorDOM(frame);
            ws.send('{"type":"images","version":1,"previews":1}');
          }
          mirror.apply(packet);
          if (!live) status("实时");
          if (awaiting && packet.resumed === awaiting) {
            clearTimeout(deadline);
            awaiting = 0;
            document.body.classList.remove("syncing");
            $("#state").textContent = reading ? "仅选文字" : "实时";
            meter.start(ws);
            if (refocus && !reading && !$("#routes").open)
              keys.focus({ preventScroll: true });
          }
          positionKeys();
        } catch {
          ws.close(4012, "Unable to render DOM");
        }
        if (resized) labelZoom();
        return;
      }
      ({ width, height, premultiplied } = packet);
      fit();
      if (live) labelZoom();
      return;
    }
    if (mode === "dom") {
      mirror?.image(data);
      return;
    }
    try {
      const stream = premultiplied;
      const frame = await createImageBitmap(data, {
        premultiplyAlpha: stream ? "none" : "premultiply",
      });
      if (ws === socket) {
        if (canvas.width !== frame.width || canvas.height !== frame.height) {
          canvas.width = frame.width;
          canvas.height = frame.height;
        }
        display.draw(frame, stream);
        if (!live) status("实时");
      }
      frame.close();
    } catch {
      ws.close(4011, "Frame unavailable");
    } finally {
      if (ws === socket && ws.readyState === 1) ws.send('{"type":"ack"}');
    }
  };
  ws.onclose = (e) => {
    if (ws !== socket) return;
    if (e.code === 4004) return location.replace("/");
    if (e.code === 4003) return location.replace("/");
    if (e.code === 1006)
      fetch("/api/devices")
        .then((r) => {
          if (r.status === 401) location.replace("/");
        })
        .catch(() => {});
    if (e.code === 4001)
      return choose("另一页面已接管。点击开始控制可重新接管。");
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
    retryTimer = setTimeout(connect, 3000);
  };
}
$("#again").onclick = connect;
$("#retry").onclick = $("#pause").onclick = () => {
  if (route) tabs.delete(tabId(route));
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
$("#zoom").onclick = (e) => {
  actual = !actual;
  e.currentTarget.setAttribute("aria-pressed", actual);
  e.currentTarget.textContent = actual ? "适配" : "1:1";
  labelZoom();
  fit();
};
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
const keyboard = bindKeyboard(keys, send, mods);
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
function mouse(type, e, button = "none", buttons = 0, clickCount = 0) {
  send({ type, ...point(e), button, buttons, clickCount });
}
surface.oncontextmenu = (e) => e.preventDefault();
surface.onpointerdown = (e) => {
  if (!e.isPrimary || !live || reading || pausedAt || awaiting) return;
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
    if (keyboard.isComposing()) keys.blur();
    positionKeys(e.clientX, e.clientY);
    keys.focus({ preventScroll: true });
    mouse("mousePressed", e, button, e.buttons, count);
  }
};
surface.onpointerleave = (e) => {
  if (e.isPrimary && e.pointerType !== "touch" && !gesture)
    send({ type: "leave" });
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
  if (actual) view.scrollBy(dx, dy);
  else
    send({
      type: "mouseWheel",
      ...point(e),
      deltaX: (dx * width) / surface.clientWidth,
      deltaY: (dy * height) / surface.clientHeight,
    });
  gesture.x = e.clientX;
  gesture.y = e.clientY;
};
surface.onpointerup = surface.onpointercancel = (e) => {
  if (!e.isPrimary || !gesture) return;
  const { touch, button, count, drag } = gesture;
  gesture = null;
  if (touch && (drag || e.type === "pointercancel")) return;
  if (touch) mouse("mousePressed", e, button, 1, count);
  mouse("mouseReleased", e, button, 0, count);
  click = { button, count, t: e.timeStamp, x: e.clientX, y: e.clientY };
};
surface.onwheel = (e) => {
  if (actual && e.altKey) return;
  e.preventDefault();
  const unit =
    e.deltaMode === 1
      ? 16
      : e.deltaMode === 2
        ? height
        : width / surface.clientWidth;
  send({
    type: "mouseWheel",
    ...point(e),
    deltaX: e.deltaX * unit,
    deltaY: e.deltaY * unit,
  });
};
const text = (value) => {
  if (value) send({ type: "text", text: value });
};
form.onsubmit = (e) => {
  e.preventDefault();
  if (!live || reading || awaiting || pausedAt) return;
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
