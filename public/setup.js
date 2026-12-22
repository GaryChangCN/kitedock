import { pairingOrigin } from "./network.js";
import { applications } from "./apps.js";

export function loginCommand(origin, pairing = false) {
  if (pairing)
    return pairingOrigin(origin) ? "kitedock device login " + origin : null;
  if (/^https:\/\/\[[a-f0-9:]+\](:\d+)?$/i.test(origin))
    return "kitedock device login '" + origin + "'";
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin)) return null;
  return "kitedock device login " + origin;
}

export function shareCommands(scope) {
  const app = applications.get(scope);
  if (!app && scope !== "all") throw Error("Unknown app");
  const share = "kitedock control " + (scope === "all" ? "codex dsh" : scope);
  return app?.native ? ["open -a " + app.label, share] : [share];
}

function command(text) {
  const row = document.createElement("div"),
    code = document.createElement("code"),
    copy = document.createElement("button");
  row.className = "command";
  code.textContent = text;
  copy.textContent = "复制";
  copy.setAttribute("aria-live", "polite");
  let timer;
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      copy.textContent = "已复制";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      copy.textContent = "请手动复制";
    }
    clearTimeout(timer);
    timer = setTimeout(() => (copy.textContent = "复制"), 2200);
  };
  row.append(code, copy);
  return row;
}

export function setupGuide(root, { back, finish }) {
  const pairing = document.documentElement.dataset.auth === "pairing";
  root.classList.add("guide");
  root.innerHTML = `
    <div class="guide-title"><h2>添加电脑</h2><button class="back">返回设备</button></div>
    <div class="guide-tabs" role="group" aria-label="添加电脑步骤">
      <button>安装配对</button><button>启动共享</button><button>网页控制</button>
    </div>
    <div class="guide-page">
      <p>在<strong>被控 Mac</strong> 上打开终端，依次运行下方命令。控制端只需浏览器。</p>
      <div><strong>安装客户端</strong> · 需要 Node.js 22 或更高版本<div class="install"></div></div>
      <div><strong>配对到本站</strong><div class="login"></div>
      ${pairing ? '在<a href="/pair" target="_blank" rel="noopener">本站配对页</a>输入终端显示的 8 位配对码，5 分钟内有效。' : "在微软验证页输入终端显示的一次性代码，用与本站相同的 Microsoft 账号登录。"}只确认自己发起的请求。</div>
      <details><summary>怎么区分多台电脑？</summary>
        首次配对会自动取名。配对后可修改下方示例名称，在这台 Mac 上运行改名命令。
        <div class="rename"></div>
      </details>
    </div>
    <div class="guide-page" hidden>
      <div><strong>在被控 Mac 上选择要共享的应用</strong>
        <div class="scope" role="group" aria-label="共享范围">
          <button value="codex">Codex</button><button value="dsh">DeepSeek Harness</button>
          <button value="opencode">OpenCode</button><button value="antigravity">Antigravity</button>
          <button value="all">Codex + DeepSeek Harness</button>
        </div>
      </div>
      <div><div class="launch-hint"></div>
        <div class="launch"></div>
      </div>
      <div><strong>启动共享</strong> · 已配对的电脑无需重新登录
        <div class="share"></div>
        保持终端运行，按 Ctrl+C 停止共享。
      </div>
    </div>
    <div class="guide-page" hidden>
      <div><strong>在控制端打开本站</strong><br>${pairing ? "输入中继的访问密码" : "登录同一个 Microsoft 账号"}，在「我的设备」里选择在线电脑，再选择应用。</div>
      <div><strong>选择控制通道</strong><br>阅读和复制文字建议用 DOM 流。图片或预览显示不完整时，切换到画面流。然后点击「开始控制」。</div>
      <div><strong>找不到电脑或应用未就绪？</strong><br>在被控 Mac 上另开终端，运行下方命令查看配对信息、本地调试端口和窗口状态。此命令不会启动或重启应用。</div>
      <div class="status"></div>
    </div>
    <div class="guide-footer"><span role="status"></span><button class="next"></button></div>`;
  const find = (selector) => root.querySelector(selector);
  const tabs = [...root.querySelectorAll(".guide-tabs button")];
  const pages = root.querySelectorAll(".guide-page");
  const choices = root.querySelectorAll(".scope button");
  const next = find(".next"),
    status = find('[role="status"]');
  const login = loginCommand(location.origin, pairing);
  find(".install").append(
    pairing ? "使用支持配对码的 CLI。已安装可跳过此步。" : "",
    command(
      pairing
        ? "npm install -g https://github.com/GaryChangCN/kitedock/archive/refs/heads/main.tar.gz"
        : "npm install -g kitedock --registry=https://registry.npmjs.org",
    ),
  );
  find(".login").append(
    login ? command(login) : "请通过 HTTPS 打开本站后获取登录命令。",
  );
  find(".rename").append(command('kitedock device rename "家里的 Mac"'));
  find(".status").append(command("kitedock status"));
  find(".back").hidden = !back;
  find(".back").onclick = back;
  function choose(scope) {
    for (const b of choices) b.setAttribute("aria-pressed", b.value === scope);
    find(".launch-hint").textContent = applications.get(scope)?.native
      ? "打开 " +
        applications.get(scope).label +
        " 独立桌面版，仅保留一个主窗口。需要 macOS 14+、Xcode 命令行工具，并为终端授予屏幕录制和辅助功能权限。仅支持画面流。"
      : "请先保存工作。下方命令会自动启动所选应用。若应用已运行但未开启本地调试，KiteDock 会先正常退出再重启它。";
    const commands = shareCommands(scope);
    find(".share").replaceChildren(command(commands.pop()));
    find(".launch").replaceChildren(...commands.map(command));
  }
  function show(step) {
    tabs.forEach((b, i) => {
      b.setAttribute("aria-pressed", i === step);
      pages[i].hidden = i !== step;
    });
    status.textContent = [
      "已配对？直接进入下一步",
      "仅共享所选应用",
      "控制台每 15 秒刷新设备",
    ][step];
    next.textContent = [
      "下一步 · 启动共享",
      "下一步 · 网页控制",
      back ? "刷新并选择设备" : "返回控制台",
    ][step];
    next.onclick =
      step < 2
        ? () => show(step + 1)
        : async () => {
            next.disabled = true;
            status.textContent = "正在刷新设备…";
            try {
              await finish();
            } finally {
              next.disabled = false;
            }
          };
  }
  tabs.forEach((b, i) => (b.onclick = () => show(i)));
  for (const b of choices) b.onclick = () => choose(b.value);
  function open(step = 0, app) {
    choose(applications.has(app) ? app : "codex");
    show(step);
  }
  open();
  return {
    open,
    update(message, canReturn) {
      find(".back").hidden = !canReturn;
      if (!pages[2].hidden) {
        if (message) status.textContent = message;
      }
    },
  };
}
