import { pairingOrigin } from "./network.js";

export function loginCommand(origin, pairing = false) {
  if (pairing)
    return pairingOrigin(origin) ? "kitedock device login " + origin : null;
  if (/^https:\/\/\[[a-f0-9:]+\](:\d+)?$/i.test(origin))
    return "kitedock device login '" + origin + "'";
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin)) return null;
  return "kitedock device login " + origin;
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
      <button>安装配对</button><button>管理投屏</button><button>网页控制</button>
    </div>
    <div class="guide-page">
      <p>在<strong>被控 Mac</strong> 上打开终端，依次运行下方命令。控制端只需浏览器。</p>
      <div><strong>安装客户端</strong> · 需要 Node.js 22 或更高版本<div class="install"></div></div>
      <div><strong>配对到本站</strong><div class="login"></div>
      ${pairing ? '在<a href="/pair" target="_blank" rel="noopener">本站配对页</a>输入终端显示的 8 位配对码，5 分钟内有效。' : "在微软验证页输入终端显示的一次性代码，用与本站相同的 Microsoft 账号登录。"}仅配对可信中继，登录者可以远程启动、重启和投屏应用。${pairing ? "知道访问密码的用户共享所有设备的管理权限。" : ""}</div>
      <details><summary>怎么区分多台电脑？</summary>
        首次配对会自动取名。配对后可修改下方示例名称，在这台 Mac 上运行改名命令。
        <div class="rename"></div>
      </details>
    </div>
    <div class="guide-page" hidden>
      <div><strong>登录后可关闭终端</strong><br>新版 CLI 会随 macOS 用户登录启动后台服务。返回「我的设备」，选择应用并点击「启动投屏」。可以同时开启多个应用。旧版已配对用户升级后，请先结束前台共享，再运行 <code>kitedock service start</code>。</div>
      <div>Codex、DeepSeek Harness 和 VS Code 需要本地调试协议（CDP）。如果应用正在运行但调试未开启，网页会先请求确认。请保存工作后再重启。</div>
      <div>VS Code 开启后可按项目选择窗口，重启会影响所有窗口。</div>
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
  const next = find(".next"),
    status = find('[role="status"]');
  const login = loginCommand(location.origin, pairing);
  find(".install").append(
    "VS Code 需要中继和 CLI 均为 0.18.0 或以上版本。已安装新版可跳过此步。",
    command(
      "npm install -g kitedock@latest --registry=https://registry.npmjs.org",
    ),
  );
  find(".login").append(
    login ? command(login) : "请通过 HTTPS 打开本站后获取登录命令。",
  );
  find(".rename").append(command('kitedock device rename "家里的 Mac"'));
  find(".status").append(command("kitedock status"));
  find(".back").hidden = !back;
  find(".back").onclick = back;
  function show(step) {
    tabs.forEach((b, i) => {
      b.setAttribute("aria-pressed", i === step);
      pages[i].hidden = i !== step;
    });
    status.textContent = [
      "已配对？直接进入下一步",
      "登录不会自动投屏应用",
      "控制台自动刷新设备",
    ][step];
    next.textContent = [
      "下一步 · 管理投屏",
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
  function open(step = 0) {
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
