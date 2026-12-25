import { appId } from "./apps.js";
const names = {
  checking: "正在检查",
  missing: "未安装",
  stopped: "未启动",
  debugOff: "调试未开启",
  window: "等待主窗口",
  multiple: "多个实例",
  ready: "可投屏",
  unknown: "状态未知",
};
export function appNote(app) {
  return app.online ? "投屏中" : names[app.state] || "未就绪";
}

export function describe(app) {
  if (app.state === "missing") return "请先在这台 Mac 上安装应用。";
  if (app.state === "multiple") return "请在 Mac 上只保留一个应用实例。";
  if (app.state === "unknown") return "无法读取应用状态，请检查 Mac 后刷新。";
  if (app.state === "checking") return "正在读取应用状态…";
  switch (app.state) {
    case "debugOff":
      return "应用正在运行，本地调试协议（CDP）未开启。投屏需要重启应用，请先保存工作。";
    case "window":
      return "本地调试协议（CDP）已开启，正在等待主窗口。";
    case "stopped":
      return "启动应用时会开启本地调试协议（CDP），仅监听这台 Mac 的回环地址。";
    default:
      return "本地调试协议（CDP）已开启。停止投屏会保留窗口和调试端口。";
  }
}

export function actions(app) {
  const buttons = [];
  const running = ["window", "ready", "debugOff"].includes(app.state);
  if (
    !app.online &&
    app.state !== "debugOff" &&
    (running || app.state === "stopped")
  )
    buttons.push(["start", app.enabled ? "恢复投屏" : "启动投屏"]);
  if (running)
    buttons.push([
      "restart",
      app.state === "debugOff" ? "重启并开启调试" : "重启应用",
    ]);
  if (app.enabled) buttons.push(["stop", "停止投屏"]);
  return buttons;
}
const messages = {
  busy: "这台 Mac 正在处理其他操作，请稍后重试。",
  changed: "应用状态已变化，未退出应用。请确认调试状态后重试。",
  failed: "操作未完成，请检查 Mac 上的保存提示、应用窗口或调试状态。",
  offline: "设备连接已断开，请在重连后检查状态。",
  unavailable: "操作不可用，请刷新并确认已启用新版后台服务。",
  timeout: "未及时收到结果，请刷新核对状态。",
  current: "已是最新稳定版。",
  updated: "新版已安装，正在重启后台服务…",
  updateFailed: "更新失败。请在 Mac 上检查 npm 全局安装路径、权限和网络。",
  restarting: "正在重启后台服务，投屏将短暂断开。",
};
function confirmation(app, action) {
  if (!app)
    return (
      (action === "update"
        ? "检查 npm 最新稳定版，有新版时全局安装并重启后台服务。"
        : "重启这台 Mac 的 KiteDock 后台服务。") +
      "投屏可能短暂断开，应用会保持运行。"
    );
  if (action === "stop")
    return "断开 " + app.label + " 的所有投屏连接？应用会保持运行。";
  if (app.id === "vscode" && action === "start")
    return "启用后，这台 Mac 上当前和后续打开的 VS Code 工作台窗口都可投屏，选择器会显示项目名。";
  if (action !== "restart") return "";
  return (
    "将退出并重新打开 " +
    app.label +
    "，开启本地调试协议（CDP）" +
    "，并开始投屏。当前任务可能中断，未保存的内容可能丢失。请先保存工作。"
  );
}

function confirmAction(title, text, label) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "manage-confirm";
    dialog.setAttribute("aria-label", title);
    const h = document.createElement("strong"),
      p = document.createElement("p");
    h.textContent = title;
    p.textContent = text;
    const cancel = document.createElement("button"),
      accept = document.createElement("button");
    cancel.textContent = "取消";
    cancel.autofocus = true;
    accept.textContent = label;
    cancel.onclick = () => dialog.close();
    accept.onclick = () => dialog.close("yes");
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue === "yes");
    };
    dialog.append(h, p, cancel, accept);
    document.body.append(dialog);
    dialog.showModal();
  });
}

const pending = new Map(),
  feedback = new Map();
export function controls(root, device, app, refresh) {
  root.replaceChildren();
  root.hidden = !(app ? app.state : device?.apps.some((a) => a.state));
  if (root.hidden) {
    if (device && !app) feedback.delete(device.id + "/service");
    return;
  }
  if (app && appId(app.id) === "vscode")
    app = { ...app, id: "vscode", label: "VS Code（所有窗口）" };
  const key = app?.id || "service";
  const messageKey = device.id + "/" + key;
  const desc = document.createElement("div"),
    group = document.createElement("div");
  desc.textContent = app
    ? describe(app) +
      (key === "vscode"
        ? " 启停和重启影响所有 VS Code 窗口。终端、扩展显示异常时请切换画面流。"
        : "")
    : "后台服务 · CLI " + device.apps.find((a) => a.version).version;
  root.classList.toggle("needs-debug", app?.state === "debugOff");
  group.className = "control-buttons";
  root.append(desc, group);
  const buttons = app
    ? actions(app)
    : [
        ["update", "检查并更新"],
        ["restart", "重启服务"],
      ];
  const feedbackBox = document.createElement("output");
  feedbackBox.setAttribute("role", "status");
  feedbackBox.textContent =
    pending.get(device.id) || feedback.get(messageKey) || "";
  for (const [action, label] of buttons) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.disabled = pending.has(device.id);
    button.className = action;
    button.onclick = async () => {
      const prompt = confirmation(app, action);
      if (
        prompt &&
        !(await confirmAction(device.label + " · " + label, prompt, label))
      )
        return;
      if (pending.has(device.id)) return;
      pending.set(device.id, "正在处理，请稍候…");
      feedbackBox.textContent = pending.get(device.id);
      for (const b of group.children) b.disabled = true;
      let message;
      try {
        const response = await fetch(
          "/api/manage/" + messageKey + "/" + action,
          {
            method: "POST",
            headers: prompt ? { "X-KiteDock-Confirm": action } : {},
            signal: AbortSignal.timeout(150000),
          },
        );
        if (response.status === 403) return location.replace("/");
        const { result } = await response.json();
        message = result === "ok" ? "" : messages[result] || messages.failed;
      } catch {
        message = messages.timeout;
      } finally {
        pending.delete(device.id);
        feedback.set(messageKey, message);
        feedbackBox.textContent = message || "";
        for (const b of group.children) b.disabled = false;
        try {
          await refresh();
        } catch {
          feedbackBox.textContent = messages.timeout;
        }
        if (message === messages.updated || message === messages.restarting)
          setTimeout(() => {
            if (feedback.get(messageKey) !== message) return;
            feedback.delete(messageKey);
            refresh().catch(() => {});
          }, 10000);
      }
    };
    group.append(button);
  }
  root.append(feedbackBox);
}
