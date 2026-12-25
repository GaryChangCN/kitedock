import { appNote, controls } from "./controls.js";
import { appId, isCodeWindow } from "./apps.js";
import { hideDevice } from "./workspace.js";
import { setupGuide } from "./setup.js";

const $ = (s) => document.querySelector(s);
export function symbol(id) {
  id = appId(id);
  if (["codex", "dsh"].includes(id)) {
    const icon = document.createElement("i");
    icon.className = "symbol " + id;
    icon.setAttribute("aria-hidden", "true");
    return icon;
  }
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "symbol " + id);
  const path = document.createElementNS(ns, "path");
  const glyphs = {
    close: "M6 6l12 12M18 6 6 18",
    device: "M5 4h14a2 2 0 012 2v10H3V6a2 2 0 012-2ZM2 19h20",
    vscode:
      "M22 3.5 17 1 8 10 3 6 1 8l4.5 4L1 16l2 2 5-4 9 9 5-2.5ZM17 7v10l-6-5Z",
  };
  path.setAttribute("d", glyphs[id] || glyphs.device);
  svg.append(path);
  return svg;
}
const streamName = (mode) => (mode === "dom" ? "DOM 流" : "画面流");

function options(list, items, value, select, empty, remove) {
  const focus = list.contains(document.activeElement)
    ? document.activeElement.value
    : null;
  const previousScroll = list.scrollTop;
  list.replaceChildren();
  if (!items.length) {
    const tip = document.createElement("div");
    tip.className = "empty";
    tip.textContent = empty;
    list.append(tip);
  }
  for (const { id, label, note, online } of items) {
    const b = document.createElement("button");
    b.value = id;
    b.setAttribute("aria-pressed", id === value);
    const svg = symbol(list.id === "hosts" ? "device" : id);
    const name = document.createElement("span"),
      status = document.createElement("small");
    name.textContent = label;
    status.textContent = note;
    if (online) status.className = "online";
    name.append(status);
    b.append(svg, name);
    b.onclick = () => select(id);
    if (!online && remove) {
      const row = document.createElement("div");
      row.className = "offline-device";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "remove-device";
      button.textContent = "删除";
      button.setAttribute("aria-label", "从列表删除 " + label);
      button.title = "保留配对，设备重新上线后自动显示";
      button.onclick = () => remove(id, button);
      row.append(b, button);
      list.append(row);
    } else list.append(b);
    if (id === focus) b.focus({ preventScroll: true });
  }
  list.scrollTop = previousScroll;
}

export function picker({
  saved,
  save,
  launch,
  restore,
  account,
  viewing,
  forgetDevice,
}) {
  const panel = $("#routes"),
    start = $("#start"),
    refresh = $("#refresh"),
    add = $("#addComputer"),
    instructions = $("#instructions");
  let devices = [],
    current,
    draft,
    preferredMode,
    request,
    timer,
    error = "",
    relay = false,
    guiding = false,
    explicit = false;
  function back() {
    if (!devices.length) return cancel();
    guiding = false;
    render();
    $("#hosts [aria-pressed=true]")?.focus();
  }
  const guide = setupGuide(instructions, {
    back,
    async finish() {
      // A manual refresh must wait for fresh devices even during a background poll.
      request?.abort();
      request = null;
      if ((await load(true)) && guiding && devices.length) back();
    },
  });
  function showGuide(step) {
    guiding = true;
    guide.open(step);
    render();
    instructions.querySelector(".guide-tabs [aria-pressed=true]").focus();
  }
  add.onclick = () => showGuide(0);
  $("#setupHelp").onclick = () => showGuide(1);
  const device = () => devices.find((d) => d.id === draft.host);
  const sameApp = (id) =>
    current && current.host === draft.host && current.app === id;
  function selectApp(preferred) {
    const apps = device()?.apps || [];
    const wanted = preferred || saved("mirror.app." + draft.host, "");
    if (isCodeWindow(wanted) && !apps.some((a) => a.id === wanted)) {
      draft.app = apps.find((a) => a.id === "vscode")?.id;
      return;
    }
    draft.app = (
      (wanted === "vscode" && apps.find((a) => isCodeWindow(a.id))) ||
      apps.find((a) => a.id === wanted && (a.online || explicit)) ||
      apps.find((a) => a.online) ||
      apps[0]
    )?.id;
  }
  function notice(message) {
    $("#notice").hidden = !message;
    $("#notice").textContent = message;
  }
  const takeoverRequired = (app) =>
    app?.busy && !sameApp(app.id) && !viewing(draft.host, app.id);
  function render() {
    const d = device(),
      apps = d?.apps || [],
      app = apps.find((a) => a.id === draft.app);
    const online = devices.filter((h) => !h.offline).length;
    add.hidden = !relay;
    add.setAttribute("aria-expanded", guiding);
    instructions.hidden = !guiding;
    $("#details").hidden = guiding;
    const reload = async () => {
      request?.abort();
      request = null;
      await load(true);
    };
    controls($("#serviceControls"), d, null, reload);
    controls($("#appControls"), d, app, reload);
    $("#setupHelp").hidden = !relay || !d || !!app?.online || !!app?.state;
    if (guiding)
      guide.update(
        error ||
          (devices.length
            ? online + " 台在线"
            : "尚未发现电脑，请确认已配对。"),
        !!current || !!devices.length,
      );
    $("#computer").textContent = d?.label || "选择设备";
    $("#presence").textContent = !d
      ? "待连接"
      : d.offline
        ? "离线"
        : "设备在线";
    $("#presence").classList.toggle("online", !!d && !d.offline);
    $("#count").textContent = devices.length
      ? online + " 台在线 · 共 " + devices.length + " 台"
      : relay
        ? "暂无可显示的电脑"
        : "";
    $("#hosts").hidden = relay && !devices.length;
    options(
      $("#hosts"),
      devices.map((h) => ({
        ...h,
        online: !h.offline,
        note: h.offline
          ? "离线"
          : h.apps.length
            ? h.apps.filter((a) => a.online).length + " 个窗口可用"
            : "正在同步应用",
      })),
      guiding ? null : draft.host,
      (id) => {
        if (id === draft.host) return guiding && back();
        guiding = false;
        draft.host = id;
        explicit = true;
        selectApp();
        render();
      },
      "尚无设备。在 Mac 上登录 KiteDock 即可开始。",
      relay ? removeOffline : null,
    );
    options(
      $("#apps"),
      apps.map((a) => ({
        ...a,
        note: !a.online
          ? appNote(a)
          : sameApp(a.id)
            ? "当前控制"
            : viewing(draft.host, a.id)
              ? "画布中"
              : a.busy
                ? "其他页面控制中"
                : "可连接",
      })),
      draft.app,
      (id) => {
        draft.app = id;
        explicit = true;
        render();
      },
      !d
        ? "等待选择在线设备"
        : d.offline
          ? "设备离线，请在 Mac 上检查 kitedock service status。"
          : "正在等待客户端上报应用…",
    );
    if (app)
      draft.mode = app.channels.includes(preferredMode)
        ? preferredMode
        : app.channels[0];
    for (const b of panel.querySelectorAll("[data-mode]")) {
      b.setAttribute("aria-pressed", b.dataset.mode === draft.mode);
      b.disabled = !app?.online || !app.channels.includes(b.dataset.mode);
    }
    const valid = app?.online && app.channels.includes(draft.mode);
    const same = app && sameApp(app.id) && draft.mode === current.mode;
    const takeover = takeoverRequired(app);
    const adding =
      current &&
      viewing(current.host, current.app) &&
      !viewing(draft.host, draft.app);
    start.hidden = !!same;
    $("#cancel").textContent = same ? "返回桌面" : "取消";
    start.disabled = !valid || !!error;
    $("#start span").textContent = takeover
      ? "接管控制"
      : adding
        ? "加入画布"
        : current
          ? "确认切换"
          : "开始控制";
    $("#hint").textContent =
      error ||
      (!app
        ? ""
        : !app.online && app.state
          ? "选择上方操作，投屏就绪后即可连接。"
          : !app.online
            ? relay
              ? "请在被控 Mac 上运行 kitedock status 检查后台服务和窗口状态。若仍用旧版前台共享，请先结束共享，再运行 kitedock service start。"
              : "请确认 " + app.label + " 已开启本地调试并打开主窗口。"
            : takeover
              ? "接管后，另一页面会断开。"
              : same
                ? "选择其他应用或通道以切换连接。"
                : viewing(draft.host, draft.app)
                  ? "此应用已在画布中。"
                  : adding
                    ? "加入画布后，点击窗口切换控制。"
                    : current
                      ? "当前桌面将保留在标签栏，切回时重新连接。"
                      : "将通过 " +
                        streamName(draft.mode) +
                        " 连接 " +
                        app.label);
    $("#hint").classList.toggle(
      "warning",
      !!error || !!takeover || (!!app && !valid),
    );
  }
  function close() {
    clearInterval(timer);
    request?.abort();
    request = null;
    panel.close();
  }
  function cancel() {
    if (!current) return;
    close();
    restore();
  }
  $("#cancel").onclick = cancel;
  panel.oncancel = (e) => {
    e.preventDefault();
    if (guiding) return back();
    cancel();
  };
  for (const b of panel.querySelectorAll("[data-mode]"))
    b.onclick = () => {
      preferredMode = b.dataset.mode;
      render();
    };
  start.onclick = () => {
    if (start.disabled) return;
    const d = device(),
      app = d?.apps.find((a) => a.id === draft.app);
    if (!app?.online) return;
    if (sameApp(app.id) && current.mode === draft.mode) return cancel();
    save("mirror.host", d.id);
    save("mirror.app." + d.id, app.id);
    if (app.channels.length > 1) save("mirror.mode", draft.mode);
    close();
    launch(
      {
        ...draft,
        deviceName: d.label,
        appName: app.label,
        streamName: streamName(draft.mode),
      },
      false,
      takeoverRequired(app),
    );
  };
  async function load(force = false) {
    if (request || !panel.open || document.hidden) return;
    const controller = (request = new AbortController());
    refresh.disabled = true;
    try {
      const response = await fetch("/api/devices?offline=1", {
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(10000),
        ]),
      });
      if (response.status === 401) return location.replace("/");
      if (!response.ok) throw Error();
      const next = await response.json();
      if (request !== controller) return;
      relay = ["microsoft", "pairing"].includes(
        response.headers.get("X-Mirror-Auth"),
      );
      account(relay, response.headers.get("X-KiteDock-User"), next);
      if (!error && !force && JSON.stringify(next) === JSON.stringify(devices))
        return;
      error = "";
      devices = next;
      if (relay && !devices.length && !guiding && !current) {
        guiding = true;
        guide.open();
      }
      let d = device();
      if (!d || (!explicit && d.offline)) {
        d =
          devices.find((h) => h.apps.some((a) => a.online)) ||
          devices.find((h) => !h.offline) ||
          devices[0];
        if (d?.id !== draft.host) draft.app = null;
        draft.host = d?.id;
      }
      selectApp(draft.app);
      render();
      return true;
    } catch {
      if (request === controller) {
        error = "设备列表获取失败，请检查网络后点击刷新。";
        render();
      }
    } finally {
      if (request === controller) {
        request = null;
        refresh.disabled = false;
      }
    }
  }
  async function removeOffline(id, button) {
    const target = devices.find((d) => d.id === id);
    if (!relay || !target?.offline) return;
    button.disabled = true;
    try {
      const removed = await hideDevice(target);
      if (removed === null) return;
      if (removed) forgetDevice(id);
      if (!panel.open) return;
      notice(removed ? "" : "该设备已重新上线，未从列表删除。");
      request?.abort();
      request = null;
      await load(true);
    } catch {
      if (panel.open) notice("未能确认删除结果，请刷新设备列表。");
    } finally {
      button.disabled = false;
    }
  }
  refresh.onclick = () => load(true);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) load(true);
  });
  function open(active, message = "", preferred = active) {
    close();
    guiding = false;
    current = active;
    explicit = !!preferred;
    if (!preferred && !current) {
      const match = /^#device=(kd_[a-f0-9]{32})\/([a-z0-9-]+)$/.exec(
        location.hash,
      );
      if (match) {
        preferred = {
          host: match[1],
          app: match[2],
          mode: saved("mirror.mode", "dom"),
        };
        explicit = true;
        history.replaceState(null, "", location.pathname);
      }
    }
    draft = preferred
      ? { ...preferred }
      : {
          host: saved("mirror.host", ""),
          mode: saved("mirror.mode", "dom") === "frames" ? "frames" : "dom",
        };

    preferredMode = draft.mode;
    $("#cancel").hidden = !current;
    notice(message);
    error = "";
    if (!preferred) selectApp();
    render();
    if (current) panel.showModal();
    else panel.show();
    start.disabled = true;
    $("#hint").textContent = "正在刷新设备列表…";
    load(true);
    timer = setInterval(load, 5000);
  }
  return { open, close };
}
