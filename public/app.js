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
  $("#keyboard").disabled = enabled;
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
function selectHost(preferred) {
  app.replaceChildren();
  const device = devices.find((d) => d.id === host.value);
  for (const item of device.apps) {
    const opt = new Option(
      item.label + (item.online ? "" : " · 未连接"),
      item.id,
    );
    opt.dataset.label = item.label;
    app.add(opt);
  }
  app.value = (
    device.apps.find((a) => a.id === preferred) ||
    device.apps.find((a) => a.online) ||
    device.apps[0]
  ).id;
}
function changeRoute() {
  keys.value = "";
  composing = false;
  click = null;
  gesture = null;

  save("mirror.host", host.value);
  save("mirror.app." + host.value, app.value);
  connect();
}
host.onchange = () => {
  selectHost(saved("mirror.app." + host.value, ""));
  changeRoute();
};
app.onchange = changeRoute;
for (const b of channels)
  b.onclick = () => {
    if (mode === b.dataset.mode && live) return;
    mode = b.dataset.mode;
    save("mirror.mode", mode);
    updateChannels();
    connect();
  };
async function init() {
  const response = await fetch("/api/devices");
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
  if (!devices.length) {
    setFolded(false);
    return status(
      "等待电脑",
      "暂无可用电脑",
      "请确认账号已获设备授权，在电脑上启动 kitedock 后重新连接。",
    );
  }
  host.replaceChildren();
  for (const device of devices) host.add(new Option(device.label, device.id));
  host.value =
    devices.find((d) => d.id === saved("mirror.host", ""))?.id || devices[0].id;
  selectHost(saved("mirror.app." + host.value, ""));
  updateChannels();
  connect();
}
let socket,
  retryTimer,
  live = false,
  actual = false,
  width,
  height,
  gesture,
  click,
  composing = false;
function send(message) {
  if (!reading && live && socket.readyState === WebSocket.OPEN)
    socket.send(JSON.stringify(message));
}
function fit() {
  if (!width || !height) return;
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
try {
  if (localStorage.getItem(toolbarKey) === "open") setFolded(false);
} catch {
  // Start folded by default.
}
function status(name, title = "", description = "", spin = false) {
  live = !title;
  document.body.classList.toggle("live", live);
  $("#state").textContent = name;
  $("#size").textContent = live ? width + " × " + height : "";
  $("section").hidden = live;
  $("h2").textContent = title;
  $("p").textContent = description;
  $(".pulse").hidden = !spin;
  $("#retry").hidden = spin || live;
  $("#pause").disabled = !live;
  $("#selectText").disabled = !live;
  surface.hidden = !live;
  canvas.hidden = !live || mode !== "frames";
  frame.hidden = !live || mode !== "dom";
  if (live) {
    const opt = app.selectedOptions[0];
    opt.textContent = opt.dataset.label;
  }
  if (!live) {
    gesture = null;
    selectText(false);
    keys.blur();
    display.clear();
    mirror?.clear();
    mirror = null;
  }
}
let autoResume = false;
document.addEventListener("visibilitychange", () => {
  if (document.hidden && socket) {
    disconnect();
    autoResume = true;
  } else if (!document.hidden && autoResume) {
    autoResume = false;
    connect();
  }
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
function disconnect(replaced = false) {
  autoResume = false;
  clearTimeout(retryTimer);
  socket?.close();
  socket = null;
  status(
    "已断开",
    replaced ? "已在另一页面接管" : "已断开画面与输入",
    "桌面应用仍在运行。",
  );
}
function connect() {
  if (!host.value || !app.value) return;
  if (document.hidden) {
    autoResume = true;
    return;
  }
  autoResume = false;
  clearTimeout(retryTimer);
  socket?.close();
  status("连接中", "正在连接 " + appName(), "", true);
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
        if (!live) status("实时");
        try {
          if (packet.root) {
            mirror?.clear();
            mirror = mirrorDOM(frame);
            ws.send('{"type":"images","version":1}');
          }
          mirror.apply(packet);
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
    if (e.code === 4001) return disconnect(true);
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
$("#retry").onclick = () => location.reload();
$("#pause").onclick = () => disconnect();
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
  if (!e.isPrimary || !live) return;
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
keys.oncompositionstart = () => {
  composing = true;
};
keys.oncompositionend = () => {
  composing = false;
  flush();
};
function flush() {
  if (composing) return;
  text(keys.value);
  keys.value = "";
}
keys.oninput = flush;
keys.onkeydown = keys.onkeyup = (e) => {
  if (composing || e.isComposing || e.keyCode === 229 || e.key === "Dead")
    return;
  if ((e.metaKey || e.ctrlKey) && e.code === "KeyV") return;
  if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) return;
  e.preventDefault();
  send({
    type: e.type === "keydown" ? "keyDown" : "keyUp",
    key: e.key,
    code: e.code,
    vk: e.keyCode,
    modifiers: mods(e),
    repeat: e.repeat,
  });
};
form.onsubmit = (e) => {
  e.preventDefault();
  if (!live || reading) return;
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

window.addEventListener("load", () =>
  init().catch(() =>
    status("离线", "无法获取设备列表", "请检查本机服务并刷新网页。"),
  ),
);
