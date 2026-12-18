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
  frame = $("iframe"),
  host = $("#host"),
  app = $("#app");
const channels = [...document.querySelectorAll("[data-mode]")];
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
let mode = saved("mirror.mode", "dom") === "frames" ? "frames" : "dom";
let devices = [],
  mirror,
  reading = false;
function selectText(enabled) {
  reading = enabled;
  $("#selectText").setAttribute("aria-pressed", enabled);
  $("#selectText").title = enabled
    ? "回到远程操作"
    : "本地选择文字，暂停远程操作";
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
const appName = () => app.selectedOptions[0]?.dataset.label || "桌面应用";
function updateChannels() {
  $("#selectText").hidden = mode !== "dom";
  for (const b of channels)
    b.setAttribute("aria-pressed", b.dataset.mode === mode);
}
const routes = $("#routes");
const start = $("#start");
function choose(message = "") {
  disconnect();
  document.body.classList.add("choosing");
  $("main").prepend(routes);
  $("section").hidden = true;
  setFolded(false);
  updateChannels();
  const online = app.selectedOptions[0]?.dataset.online === "true";
  start.disabled = !online;
  $("#hint").textContent =
    message ||
    (online
      ? "应用在线，可以开始控制"
      : devices.length
        ? "应用未连接。请在电脑上启动共享后刷新。"
        : "暂无在线设备。请在电脑上运行 kitedock 后刷新。");
  $("#hint").classList.toggle("online", online && !message);
}
function selectHost(preferredApp) {
  app.replaceChildren();
  const device = devices.find((d) => d.id === host.value);
  const apps = device?.apps || [];
  for (const item of apps) {
    const opt = new Option(
      item.label + (item.online ? "" : " · 未连接"),
      item.id,
    );
    opt.dataset.label = item.label;
    opt.dataset.online = item.online;
    app.add(opt);
  }
  app.disabled = !apps.length;
  const preferred = preferredApp || saved("mirror.app." + host.value, "");
  app.value =
    (
      apps.find((a) => a.id === preferred && a.online) ||
      apps.find((a) => a.online) ||
      apps[0]
    )?.id || "";
  choose();
}
host.onchange = () => selectHost();
app.onchange = () => choose();
for (const b of channels)
  b.onclick = () => {
    if ($("#refresh").disabled || mode === b.dataset.mode) return;
    mode = b.dataset.mode;
    choose();
  };
start.onclick = () => {
  if (start.disabled) return;
  save("mirror.host", host.value);
  save("mirror.app." + host.value, app.value);
  save("mirror.mode", mode);
  document.body.classList.remove("choosing");
  $("#toolbar").insertBefore(routes, $(".device"));
  setFolded(saved(toolbarKey, "folded") !== "open");
  connect();
};
async function init() {
  $("#refresh").disabled = host.disabled = app.disabled = start.disabled = true;
  $("#hint").textContent = "正在获取设备列表…";
  try {
    const response = await fetch("/api/devices", {
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 401) return location.replace("/");
    if (!response.ok) throw Error("Relay unavailable");
    $("#logout").hidden = response.headers.get("X-Mirror-Auth") !== "microsoft";
    $("#manage").hidden = $("#logout").hidden;
    const user = response.headers.get("X-KiteDock-User");
    if (user) {
      $("#logout").title = "退出 Microsoft 账号 " + user;
      $("#logout").setAttribute("aria-label", $("#logout").title);
    }
    devices = await response.json();
    const previousApp = app.value;
    const previous = host.value || saved("mirror.host", "");
    host.replaceChildren();
    for (const device of devices) host.add(new Option(device.label, device.id));
    host.disabled = !devices.length;
    host.value =
      devices.find((d) => d.id === previous)?.id || devices[0]?.id || "";
    selectHost(previous === host.value ? previousApp : undefined);
  } catch {
    devices = [];
    host.replaceChildren();
    app.replaceChildren();
    choose("获取设备列表失败，请刷新重试。");
  } finally {
    $("#refresh").disabled = false;
  }
}
$("#refresh").onclick = init;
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
function status(name, title = "", description = "", spin = false) {
  live = !title;
  document.body.classList.toggle("live", live);
  $("#state").textContent = name;
  $("#size").textContent = live ? width + " × " + height : "";
  $("section").hidden = live;
  $("h2").textContent = title;
  $("p").textContent = description;
  $(".pulse").hidden = !spin;
  $("#retry").hidden = live;
  $("#pause").disabled = !live;
  $("#selectText").disabled = !live;
  $("#keyboard").disabled = !live || reading;
  surface.hidden = !live;
  canvas.hidden = !live || mode !== "frames";
  frame.hidden = !live || mode !== "dom";
  if (live) {
    clearTimeout(deadline);
    const opt = app.selectedOptions[0];
    opt.textContent = opt.dataset.label;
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
  status("退出失败", "未能注销，请再次尝试");
};
function disconnect() {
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
  if (!host.value || !app.value) return;
  disconnect();
  if (document.hidden) {
    autoResume = true;
    return;
  }
  status("连接中", "正在连接 " + appName(), "", true);
  deadline = setTimeout(
    () => choose("连接超时，请刷新设备列表或尝试另一通道。"),
    20000,
  );
  const target = host.value + "/" + app.value;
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
            ws.send('{"type":"images","version":1}');
          }
          mirror.apply(packet);
          if (!live) status("实时");
          if (awaiting && packet.resumed === awaiting) {
            clearTimeout(deadline);
            awaiting = 0;
            document.body.classList.remove("syncing");
            $("#state").textContent = reading ? "仅选文字" : "实时";
            if (refocus && !reading) keys.focus({ preventScroll: true });
          }
          positionKeys();
        } catch {
          ws.close(4012, "Unable to render DOM");
        }
        if (resized) $("#size").textContent = width + " × " + height;
        return;
      }
      ({ width, height, premultiplied } = packet);
      fit();
      if (live) $("#size").textContent = width + " × " + height;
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
    if (e.code === 4010) {
      const opt = app.selectedOptions[0];
      opt.textContent = opt.dataset.label + " · 未连接";
    }
    status(
      "重新连接中",
      e.code === 4012 ? "DOM 流连接中断" : "暂时无法连接 " + appName(),
      e.code === 4012
        ? "可切换到画面流。页面将自动重试。"
        : "请确认 " +
            host.selectedOptions[0].textContent +
            " 的 " +
            appName() +
            " 已开启 CDP。可切换其他应用，或等待自动重试。",
    );
    retryTimer = setTimeout(connect, 3000);
  };
}
$("#retry").onclick = $("#pause").onclick = () => choose();
$("#full").onclick = () =>
  document.fullscreenElement
    ? document.exitFullscreen()
    : document.documentElement.requestFullscreen();
$("#zoom").onclick = (e) => {
  actual = !actual;
  e.currentTarget.setAttribute("aria-pressed", actual);
  e.currentTarget.textContent = actual ? "适配" : "1:1";
  fit();
};
$("#keyboard").onclick = (e) => {
  form.hidden = !form.hidden;
  e.currentTarget.setAttribute("aria-pressed", !form.hidden);
  if (!form.hidden) $("#draft").focus();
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

$("main").prepend(routes);
updateChannels();
window.addEventListener("load", init);
