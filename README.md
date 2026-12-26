# KiteDock · 鸢坞

**简体中文** · [English](README.en.md)　｜　[官网](https://kitedock.garychang.cn/) · [界面演示](https://kitedock.garychang.cn/#tour) · [更新日志](https://kitedock.garychang.cn/#changelog) · [npm](https://www.npmjs.com/package/kitedock) · [AGPL-3.0](LICENSE)

**KiteDock 是一款自托管的 Coding Agent 投屏器。** 把 Mac 上的 Codex、DeepSeek Harness 和 VS Code 窗口投到浏览器。你可以在手机或另一台电脑上查看进度、输入指令、确认改动。任务继续在原来的 Mac 上运行，无需在另一台设备上复制项目或安装依赖。

[![多应用无限画布，左侧 Codex 讨论天气卡片排版，右侧 DeepSeek Harness 展示温度换算代码，两个历史侧栏均已展开](docs/assets/canvas.png)](https://kitedock.garychang.cn/#tour)

*两个窗口截自真实桌面客户端。设备和问答使用预设演示数据。*

[快速开始](#快速开始) · [应用与通道](#应用与通道) · [投屏操作](guides/usage.md) · [配对码部署](guides/lan.md) · [OAuth 部署](guides/public.md) · [常用命令](#常用命令) · [开发](#开发与发布)

## 快速开始

先选登录方式。两种方式都能使用相同的投屏功能，区别在于谁能访问设备。

| 模式 | 适用场景 | 如何登录和配对 |
| --- | --- | --- |
| **配对码** | 个人使用、可信局域网、[内网 NAS](guides/lan.md#docker-compose) | 浏览器使用访问密码，Mac 用 8 位一次性码加入。所有登录者均可操作全部已配对设备 |
| **Microsoft OAuth** | 公网、多人使用、按账号隔离设备 | 浏览器和 Mac 用同一个获准账号。可选 [NAS 隧道](#在-nas-部署) 或 [云服务器](#独立服务器部署) |

已有 OAuth 中继可[直接配对](#已有公网中继)。配对码也支持[在 HTTPS 反向代理后部署](guides/lan.md#https-反向代理)。

### 配对码模式

下面以局域网为例。**默认 HTTP 不加密，仅限可信局域网。** 持有访问密码的人可操作所有配对设备。不要将端口暴露到公网。已配对其他服务器的 Mac 切换配对后会停止旧投屏，请先确保有其他访问方式。

1. **启动中继**。推荐 Node.js 24。配对码模式需要 KiteDock 0.16.0 或以上版本。在 Mac 安装 CLI，运行中继并保留终端。

   ```sh
   npm install -g kitedock@latest
   kitedock relay pairing
   ```

   记下终端打印的地址和本次访问密码。多网卡可指定 `kitedock relay pairing 192.168.1.20`。也可以[不全局安装，直接从源码运行](guides/lan.md)。

2. **配对 Mac**。另开终端，把示例地址换成上一步的完整地址。

   ```sh
   kitedock device login http://192.168.1.20:8080 --name "家里的 Mac"
   ```

   在自动打开的页面输入访问密码和终端显示的 8 位一次性码。看到 `Paired` 即完成，以后无需重复配对。

3. **网页启动投屏**。配对后，macOS 会自动启动后台服务，可以关闭配对终端。在「我的设备」选中 Mac 和应用，点击「启动投屏」。如果运行中的 Codex、DeepSeek Harness 或 VS Code 未开启调试，请先保存工作，再确认重启。

4. **在手机上查看**。打开同一个中继地址，输入访问密码，在「我的设备」中选择 Mac、应用和通道，点击「开始控制」。用「＋」添加第二个应用，再点「无限画布 → 多应用」即可并排查看。

保持 Mac 唤醒、联网，保持中继运行。网页「停止投屏」保留应用和窗口。重启中继后重新登录网页，设备配对会保留。

### 已有公网中继

使用 Node.js 22 或更高版本。在 Mac 上将示例域名换成你的中继域名，按终端提示用 Microsoft 账号完成设备码验证，再从浏览器登录同一账号。首次投屏前保存工作。

```sh
npm install -g kitedock
kitedock device login mirror.example.org
```

### 安装控制台

通过 HTTPS 打开中继，在登录页或「我的设备」右上角点击「安装应用」，即可将 KiteDock 添加到桌面或主屏幕。iPhone 和 iPad 请在 Safari 中选择「分享」→「添加到主屏幕」。使用局域网 HTTP 地址时，直接在浏览器中使用。

安装后可在独立窗口中投屏，仍需连接中继。控制台不离线缓存投屏画面、会话内容或剪贴板。中继升级后，刷新或重新打开控制台即可加载新版。

## 应用与通道

网页管理需要同时更新中继和 CLI。旧版已配对设备无需重新登录，先结束前台投屏，再运行一次 `kitedock service start`。在「我的设备」里选择应用和通道。

| Mac 应用 | 采集方式 | 可用通道 |
| --- | --- | --- |
| Codex | CDP | DOM 流、画面流 |
| DeepSeek Harness | CDP | DOM 流、画面流 |
| VS Code 桌面版 | CDP | 按项目窗口选择 DOM 流或画面流 |

- **DOM 流**适合读代码、看长对话和选择文字。遇到排版、图片或动画显示不完整时可切换到**画面流**。
- VS Code 使用本机 CDP。启动投屏后，当前和新开的工作台窗口都可连接。用「＋」分别添加项目，再打开「无限画布 → 多应用」并排查看。重启 VS Code 会影响所有窗口。
- [无限画布](guides/usage.md#多应用无限画布)可缩放、平移和混排两种通道。默认只有当前标签保持连接。多应用模式下，蓝框标记接收输入的窗口。
- [输入与剪贴板](guides/usage.md#输入与远端剪贴板)支持拼音、草稿和远端复制粘贴。应用内的复制粘贴使用 Mac 剪贴板，预览内容需主动获取。

## 常用命令

| 目标 | 命令 |
| --- | --- |
| 管理后台服务 | `kitedock service start / status / restart / stop` |
| 查看配对、应用端口和窗口 | `kitedock status` |
| 修改设备名称 | `kitedock device rename "工作电脑"` |
| 撤销设备并清除本机凭据 | `kitedock device logout` |
| 检查或安装 npm 稳定版 | `kitedock update --check` / `kitedock update` |

更多操作见[客户端管理](guides/usage.md#客户端管理)，包括离线退出、切换服务器和后台服务管理。

## 部署中继

### 在 NAS 部署

内网使用[局域网 Compose](guides/lan.md)。需要外网访问时，按 [Cloudflare Tunnel 指南](guides/public.md#在-nas-部署)配置域名、Microsoft 登录和账号白名单。

### 独立服务器部署

已有域名和公网主机可通过 [Caddy 直连](guides/public.md#独立服务器部署)。另见[邀请用户](guides/public.md#邮箱白名单与一次性邀请)和[更新与回滚](deploy/README.md)。

## 安全与撤销

获准操作窗口的人可以输入指令、批准请求，可能借此访问文件或执行命令。中继能接触投屏内容和输入，请只使用可信主机。

- **删除离线设备**只清理列表，设备重连会再次显示。**解除配对**会撤销凭据并断开连接。
- **退出网页登录**只结束当前浏览器会话。访问密码泄露时，更换密码并重启中继，再解除不认识的设备配对。
- 请勿分享 `~/.kitedock/device.json`、数据库、环境文件或配对码。详见[局域网访问边界](guides/lan.md)和[公网安全说明](guides/public.md#安全与撤销)。

## 开发与发布

推荐 Node.js 24。运行 `npm ci && npm test`。用 `npm run pairing` 测试配对码模式。`npm start` 仅启动回环地址上的无认证开发服务，请勿对外开放。

| 目录 | 职责 |
| --- | --- |
| [src/cli](src/cli) / [src/desktop](src/desktop) | 命令、配对和更新 / 窗口发现、采集和输入 |
| [src/relay](src/relay) / [src/shared](src/shared) | 登录、设备和 WebSocket 中继 / 共享校验 |
| [public](public) / [docs](docs) | 浏览器控制台 / 双语官网 |
| [test](test) / [deploy](deploy) | 回归测试 / 部署与回滚 |

推送 `main` 构建测试制品和镜像。使用 `vX.Y.Z` 同时发布中继与同版本 CLI，使用 `web-vX.Y.Z` 单独发布网页服务。[发布记录](https://github.com/GaryChangCN/kitedock/releases) · [待办清单](TODO.md)

## 许可证

KiteDock 源代码采用 [GNU Affero General Public License 第 3 版](LICENSE)（`AGPL-3.0-only`）。第三方应用的名称、商标、图标和界面归各自权利人所有。
