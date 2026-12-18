const $ = (s) => document.querySelector(s);
const icons = {
  device: "M4 4h16v12H4z M12 16v4 M8 20h8",
  app: "M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z",
};
const streamName = (mode) => (mode === "dom" ? "DOM 流" : "画面流");

function options(list, items, value, select, empty) {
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
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS(svg.namespaceURI, "path");
    svg.setAttribute("viewBox", "0 0 24 24");
    path.setAttribute("d", list.id === "hosts" ? icons.device : icons.app);
    svg.append(path);
    const name = document.createElement("span"),
      status = document.createElement("small");
    name.textContent = label;
    status.textContent = note;
    if (online) status.className = "online";
    name.append(status);
    b.append(svg, name);
    b.onclick = () => select(id);
    list.append(b);
    if (id === focus) b.focus({ preventScroll: true });
  }
  list.scrollTop = previousScroll;
}

export function picker({ saved, save, launch, restore }) {
  const panel = $("#routes"),
    start = $("#start"),
    refresh = $("#refresh");
  let devices = [],
    current,
    draft,
    request,
    timer,
    error = "",
    explicit = false;
  const device = () => devices.find((d) => d.id === draft.host);
  const sameApp = (id) =>
    current && current.host === draft.host && current.app === id;
  function selectApp(preferred) {
    const apps = device()?.apps || [];
    const wanted = preferred || saved("mirror.app." + draft.host, "");
    draft.app = (
      apps.find((a) => a.id === wanted && (a.online || explicit)) ||
      apps.find((a) => a.online) ||
      apps[0]
    )?.id;
  }
  function notice(message) {
    $("#notice").hidden = !message;
    $("#notice").textContent = message;
  }
  function render() {
    const d = device(),
      apps = d?.apps || [],
      app = apps.find((a) => a.id === draft.app);
    const online = devices.filter((h) => !h.offline).length;
    $("#computer").textContent = d?.label || "选择设备";
    $("#count").textContent = devices.length
      ? online + " / " + devices.length + " 在线"
      : "";
    options(
      $("#hosts"),
      devices.map((h) => ({
        ...h,
        online: !h.offline,
        note: h.offline
          ? "离线"
          : h.apps.length
            ? "在线 · " + h.apps.filter((a) => a.online).length + " 个可用应用"
            : "正在同步应用",
      })),
      draft.host,
      (id) => {
        if (id === draft.host) return;
        draft.host = id;
        explicit = true;
        selectApp();
        render();
      },
      "尚无设备。在电脑上运行 kitedock 登录并选择共享的应用。",
    );
    options(
      $("#apps"),
      apps.map((a) => ({
        ...a,
        note: !a.online
          ? "未就绪"
          : sameApp(a.id)
            ? "当前控制"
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
          ? "此设备离线，请在这台电脑上启动 kitedock。"
          : "正在等待客户端上报应用…",
    );
    for (const b of panel.querySelectorAll("[data-mode]")) {
      b.setAttribute("aria-pressed", b.dataset.mode === draft.mode);
      b.disabled = !app?.online || !app.channels.includes(b.dataset.mode);
    }
    const valid = app?.online && app.channels.includes(draft.mode);
    const same = app && sameApp(app.id) && draft.mode === current.mode;
    const takeover = app?.busy && !sameApp(app.id);
    start.disabled = !valid || !!error || !!same;
    $("#start span").textContent = same
      ? "当前连接"
      : takeover
        ? "接管控制"
        : current
          ? "确认切换"
          : "开始控制";
    $("#hint").textContent =
      error ||
      (!app
        ? ""
        : !app.online
          ? "请确认 " + app.label + " 已开启本地调试，客户端正在共享。"
          : takeover
            ? "接管后，另一页面会断开。"
            : same
              ? "你正在控制这个应用。"
              : current
                ? "当前桌面将保留在标签栏，切回时重新连接。"
                : "将通过 " + streamName(draft.mode) + " 连接 " + app.label);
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
    cancel();
  };
  for (const b of panel.querySelectorAll("[data-mode]"))
    b.onclick = () => {
      draft.mode = b.dataset.mode;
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
    save("mirror.mode", draft.mode);
    close();
    launch({
      ...draft,
      deviceName: d.label,
      appName: app.label,
      streamName: streamName(draft.mode),
    });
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
      $("#logout").hidden =
        response.headers.get("X-Mirror-Auth") !== "microsoft";
      $("#manage").hidden = $("#logout").hidden;
      const next = await response.json();
      if (request !== controller) return;
      if (!error && !force && JSON.stringify(next) === JSON.stringify(devices))
        return;
      error = "";
      devices = next;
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
  refresh.onclick = () => load(true);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) load(true);
  });
  function open(active, message = "", preferred = active) {
    close();
    current = active;
    explicit = !!preferred;
    draft = preferred
      ? { ...preferred }
      : {
          host: saved("mirror.host", ""),
          mode: saved("mirror.mode", "dom") === "frames" ? "frames" : "dom",
        };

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
    timer = setInterval(load, 15000);
  }
  return { open, close };
}
