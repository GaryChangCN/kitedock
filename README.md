# KiteDock · 鸢坞

**你的 AI 编程遥控器**。从浏览器接着操作 Mac 上正在运行的 Codex、DeepSeek Harness、OpenCode 和 Antigravity。

[官网](https://kitedock.garychang.cn/) · [界面演示](https://kitedock.garychang.cn/#tour) · [快速开始](https://kitedock.garychang.cn/#start) · [更新日志](https://kitedock.garychang.cn/#changelog) · [待办清单](TODO.md) · [npm](https://www.npmjs.com/package/kitedock) · [安全与撤销](#安全与撤销)

**多应用无限画布**让你一边看 Codex 改界面，一边看 DeepSeek Harness 跑测试。点击窗口就能切换控制，蓝框标出当前接收输入的应用。

[![KiteDock 多应用无限画布示意图，左侧 Codex 展示天气卡片，右侧 DeepSeek Harness 检查温度换算](docs/assets/canvas.png)](https://kitedock.garychang.cn/#tour)

*图中的设备、项目和对话均为虚构示例。*

<details>
<summary>查看单应用示例 · Codex 对话和文件变更</summary>

[![KiteDock 远程会话实拍，浏览器中显示 Codex 的对话和文件变更](docs/assets/readme.png)](https://kitedock.garychang.cn/#tour)

*截图来自 KiteDock 实际界面，使用演示设备、项目和对话。浏览器外框和示例地址为展示而绘制。*

</details>

## 和其他远程工具有什么区别？

出门前让 Codex 修改代码，路上想看看进度？打开你自己部署的 KiteDock，选中那台 Mac，就能展开改动、补充需求或确认下一步。回来后，电脑上还是这条会话。

| 场景 | 适合的方式 |
| --- | --- |
| 操作整个桌面、调整系统设置 | 远程桌面 |
| 在另一台机器上运行代码，让任务独立于本机 | 云端开发环境 |
| 只收发消息和查看回复 | 对话同步工具 |
| **并排查看多个编程应用、切换会话、确认变更** | **KiteDock，按应用共享主窗口** |

项目、依赖和会话仍在原来的 Mac 上。读文字可用 DOM 增量流，看图或遇到布局不完整时可以切换 WebP / PNG 画面流。两种通道都支持中文输入。独立弹窗和系统界面可能无法显示。

## 快速开始

1. **搭中继**。选择 [NAS 部署](#在-nas-部署) 或 [独立服务器部署](#独立服务器部署)，配置 HTTPS、Microsoft 登录和白名单。官网是静态介绍页，登录请使用自己的中继域名。
2. **配对 Mac**。安装 Node.js 22 或更高版本，在中继网页点击「添加电脑」，按指引安装客户端、配对并按应用提示配置权限。详见 [登录和连接电脑](#登录和连接电脑)。
3. **开始共享**。先保存工作，未开启本地调试的 Codex 或 DeepSeek Harness 会自动重启。在 Mac 的终端运行 `kitedock control codex`、`kitedock control dsh`、`kitedock control opencode` 或 `kitedock control antigravity`。保持电脑唤醒、联网和客户端前台运行。按 Ctrl+C 停止共享。
4. **浏览器接手**。用同一账号登录自己的中继，选择电脑、应用和通道，点击「开始控制」。

要使用图中的双应用布局，请在第 3 步运行 `kitedock control codex dsh`。在控制页打开第一个应用后，点「＋」添加第二个应用，再点控制栏的「无限画布」和画布下方的「多应用」。

Mac 主动通过出站 WSS 连接中继，无需打洞或在 Mac 的网络上开放入站端口。中继负责账号验证、设备管理和转发连接，可以接触画面和输入内容。请在可信主机上部署。桌面客户端仅转发允许的操作，不向网页开放任意 CDP 指令。

**权限边界**  获准的用户能看到应用内容、输入文字、执行对话中的操作和批准请求。多用户模式按设备分配权限，列表和控制连接均由服务器校验。仅在本人拥有或明确获准的设备和网络上使用。上线前请读完下面的安全说明。

## 在 NAS 部署

需要 Docker Compose v2、Cloudflare 托管的域名、Microsoft 账号。支持 Linux amd64 和 arm64。无需在路由器开放端口。

1. 下载 [compose.yaml](https://github.com/GaryChangCN/kitedock/blob/main/compose.yaml) 和 [.env.example](https://github.com/GaryChangCN/kitedock/blob/main/.env.example) 到同一私有目录。将后者复制为 `.env`，权限设为 600。
2. 在 [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/get-started/) 创建隧道，配置一个独立的公开主机名（例如 `mirror.example.org`），服务地址填 `http://relay:8080`。将隧道令牌写入 `TUNNEL_TOKEN`，将 `PUBLIC_ORIGIN` 设为 `https://mirror.example.org`，末尾不带斜杠。保留原始 Host。不要对该域名启用强制缓存、脚本重写或请求内容日志。
3. 在 [Microsoft Entra 管理中心](https://entra.microsoft.com/) 的「应用注册」创建应用。目录需要允许你[注册应用](https://learn.microsoft.com/entra/identity-platform/quickstart-register-app)。默认使用个人 Microsoft 账号，选择支持个人账号的受众，Web 平台的重定向 URI 填 `https://mirror.example.org/auth/callback`，并替换为自己的主机名。仅供某个组织使用时，选择单租户应用，并配置 `MICROSOFT_TENANT_ID` 为该组织的目录 GUID。仅支持微软全球云。
4. 将应用程序（客户端）ID 填入 `MICROSOFT_CLIENT_ID`。在「证书和密码」创建客户端密码，将其**值**填入 `MICROSOFT_CLIENT_SECRET` 并记录到期日。不要使用密码 ID。在身份验证设置中启用「允许公共客户端流」，供 [CLI 设备码登录](https://learn.microsoft.com/entra/identity-platform/v2-oauth2-device-code) 使用。KiteDock 只请求 `openid profile`，无需邮件、文件、仓库权限或 Graph API 调用。
5. 先将 `MICROSOFT_ALLOWED_IDS` 留空，执行以下命令。此时所有设备访问都会被拒绝。用自己账号在网页完成 Microsoft 登录，拒绝页将显示当前身份的对象 ID（`oid`）。将它填入 `MICROSOFT_ALLOWED_IDS` 后运行 `docker compose up -d --force-recreate relay`，重新登录。多个对象 ID 用英文逗号分隔。请核对用户身份后再加入白名单，勿直接信任他人转发的 ID。

```sh
docker compose config --quiet
docker compose pull
docker compose up -d
docker compose ps
```

两份 Compose 默认通过南京大学镜像站拉取 KiteDock，通过 DaoCloud 拉取 cloudflared 或 Caddy。镜像按上游多架构清单的 SHA-256 摘要固定，`latest` 标签变化不会自动升级。升级时请同步更新标签和摘要。

若镜像站不可用，可将 [.env.example](.env.example) 末尾对应的官方源配置复制到 `.env` 并取消注释，再执行 `docker compose pull` 和 `docker compose up -d`。已有 `KITEDOCK_IMAGE` 等配置会覆盖默认地址，切回国内镜像站时请移除这些覆盖项。

## 独立服务器部署

NAS 和云主机运行完全相同的镜像。独立服务器也可沿用上面的隧道方案。若希望通过公网直连，将域名的 A 或 AAAA 记录指向主机，准备 TCP 80 和 443 端口供 Caddy 使用。采用 [compose.direct.yaml](https://github.com/GaryChangCN/kitedock/blob/main/compose.direct.yaml) 和同一份配置模板，保留 Microsoft 和 PUBLIC_ORIGIN 设置，省略 TUNNEL_TOKEN。不要同时启动两个入口或将 8080 直接暴露到公网。

```sh
docker compose -f compose.direct.yaml config --quiet
docker compose -f compose.direct.yaml up -d
```

两种部署都使用名为 kitedock-data 的 Compose 数据卷。迁移前停止旧 relay 并备份整个卷，新主机按原权限恢复到新项目的同名卷，保留原域名、OAuth 应用和白名单。确认旧实例停止后再切换 DNS。不要用 `docker compose down -v`，删除卷会丢失设备登记。更换域名需要同步修改 Microsoft 回调地址、PUBLIC_ORIGIN 并重新登录客户端。

## 通过 GitHub Actions 更新服务器

已运行 Compose 的 Linux 主机可选用 [Deploy relay](.github/workflows/deploy.yml) 更新 relay。支持 Azure OIDC 和 SSH，保留服务器上的登录配置和数据卷。发布后自动部署默认关闭。配置、手动触发、Agent 命令及回滚见 [部署指南](deploy/README.md)。

## 邮箱白名单与一次性邀请

使用包含邀请功能的新版镜像和持久化数据卷。在服务器 Compose 目录运行以下命令，替换示例邮箱。管理员通过私密渠道将输出的链接和邀请码交给该邮箱的持有人。

```sh
docker compose exec -T relay node invite.js issue guest@example.org
```

受邀者打开本站 `/invite`，输入邮箱和邀请码，然后使用匹配的 Microsoft 账号登录。仅此流程额外请求 `email` 权限。微软签名令牌中须包含匹配的邮箱，别名可能不匹配。邀请码有效期为 24 小时，成功绑定一次后失效，重新签发会替换未使用的旧码。不要将邀请码发至公开仓库或日志。

绑定成功后，以后网页登录和 CLI 配对都使用该租户下的微软对象 ID。每个邮箱与账号一一对应，无法查看他人的电脑。中继在 SQLite 中保存邮箱、待用邀请码的摘要与有效期，绑定后删除摘要并保存对象 ID。管理员撤销该邮箱授权可运行以下命令。

```sh
docker compose exec -T relay node invite.js revoke guest@example.org
```

签发和撤销邀请无需重启。仅通过邮箱授权的账号在撤销后无法再访问，现有连接在下一次心跳检查时关闭。若同一账号也列在 `MICROSOFT_ALLOWED_IDS`，须移除该独立授权并重建中继才能完全停用。撤销邮箱授权不会删除配对记录。

## 登录和连接电脑

使用 Node.js 22 或更高版本。内置 macOS 应用发现规则。请先用 Microsoft 账号登录网页确认服务器可用。新加电脑无需修改白名单。新增账号可使用下方的邮箱邀请，也可更新 `MICROSOFT_ALLOWED_IDS` 并重建 relay。

登录后点击「我的设备」下的「添加电脑」，可按步骤复制本站的配对命令和所选应用的启动命令。还没有设备时会自动打开教程。已配对的电脑离线时，点击「查看启动共享的步骤」即可跳过配对。控制端只需浏览器。

从 0.3.x 升级前请备份数据卷。先用旧客户端退出旧配对，服务端和客户端一起升级到 0.4.x。旧 GitHub 登录和设备凭据不会自动迁移到 Microsoft，须重新登录绑定。原域名和隧道可以保留。删除旧登录配置，在微软应用中注册同域名的回调地址。

```sh
npm install --global kitedock@0.15.0 --registry=https://registry.npmjs.org
kitedock --version
kitedock device login mirror.example.org --name "家里的 Mac"
kitedock status
```

首次登录时，终端显示一次性验证码。按终端显示的地址，在 [Microsoft 个人账号验证页](https://www.microsoft.com/link) 或 [组织账号验证页](https://microsoft.com/devicelogin) 输入该码，核对 OAuth 应用的所有者和当前 Microsoft 账号。只确认自己发起的请求，不要把验证码发送给他人。macOS 自动打开浏览器，可加 `--no-open` 改为手动打开。可省略 `--name` 使用随机别名，也兼容旧参数 `--device`。同一账号下使用不同的设备名。

中继验证 Microsoft ID 令牌的签名、签发方、受众、有效期和租户，使用 [对象 ID](https://learn.microsoft.com/entra/identity-platform/id-token-claims-reference) 匹配白名单。邮箱和显示名称不会授予访问权限。设备归属按租户和对象 ID 隔离，允许不同账号使用相同设备名。服务器保存设备凭据摘要及归属，邀请记录保存在同一数据卷。

本机 `~/.kitedock/device.json` 保存该设备专属凭据，不要复制到其他电脑。每个本地用户一次绑定一台服务器。登录后需在前台显式启动共享。

### 停止共享和切换服务器

以下分组命令适用于 CLI 0.14.0 及以上版本。

- `kitedock control stop` 可在另一个终端停止当前系统用户的所有本机共享，包括正在重连的进程。保留配对，桌面应用继续运行。
- `kitedock device status` 查看配对的服务器、设备名和账号 ID。`kitedock control status` 检查本机应用端口和窗口。`kitedock status` 一次查看两类信息。
- 若要撤销旧设备，先运行 `kitedock device logout`。旧服务器无法访问时，使用 `kitedock device logout --local` 清除本机配对，旧服务器上的设备记录仍会保留。恢复访问后可在旧站点「管理设备」中移除。
- 也可以在交互式终端直接运行 `kitedock device login new.example.org`。确认后仅联系新服务器，登录成功才替换本机配对，默认沿用设备名。取消或登录失败会保留旧配对。切换不会撤销旧服务器上的设备。

切换或清除配对后，使用旧配对的新版共享进程会停止。新服务器登录成功后，需重新运行共享命令。

### 更新 CLI

从 0.14.0 起，运行 `kitedock update --check` 可只检查版本，运行 `kitedock update` 会通过 npm 全局安装最新稳定版。命令不会降级、修改配对或中断正在运行的共享。更新后在原终端按 Ctrl+C 停止旧共享，再执行共享命令。0.13.0 及更早版本请先执行一次 `npm install -g kitedock@latest --registry=https://registry.npmjs.org`。

从 0.9.1 起，在终端启动共享时，客户端会在后台向 npm 官方仓库查询 KiteDock 最新稳定版。每台 Mac 的同一用户每天最多查询一次，长时间运行也会检查。有新版时显示版本号和升级命令，不会自动安装或重启。检查不发送配对信息、应用内容或中继地址。设置 `NO_UPDATE_NOTIFIER=1` 可关闭提醒。CI 和非交互日志默认跳过。

### 选择共享的应用

| Mac 应用 | 共享命令 | 可用通道 |
| --- | --- | --- |
| Codex | `kitedock control codex` | DOM 流、画面流 |
| DeepSeek Harness | `kitedock control dsh` | DOM 流、画面流 |
| OpenCode 桌面版 | `kitedock control opencode` | 单窗口画面流 |
| Antigravity 独立桌面版 | `kitedock control antigravity` | 单窗口画面流 |

**OpenCode 和 Antigravity** 需要客户端和中继均为 0.9.0 或以上。已有 Microsoft 配对可继续使用。请使用 macOS 14 或以上版本，安装 Xcode 命令行工具（`xcode-select --install`）。在「系统设置 → 隐私与安全性」中，给运行 KiteDock 的终端开启屏幕录制和辅助功能权限，然后重启终端。这些是系统级权限，请只授予可信终端，用完可以撤回。

正常打开 OpenCode 或 Antigravity，每款应用仅留一个可见主窗口，保持在当前桌面，避免最小化。无需开启调试端口。首次使用会在本机用 Swift 编译窗口助手。支持点击、滚动、文字输入和常用编辑键，使用 PNG 画面流，暂不支持 DOM、远端缩放和画质切换。当前适配独立桌面版，不含终端 TUI 和 Antigravity IDE。窗口关闭、隐藏或出现多个主窗口时，连接可能中断。

**Codex 和 DeepSeek Harness** 请先保存工作。从客户端 0.10.0 起，共享命令会检查所选应用的本地调试端口，已就绪时直接连接，未运行时自动启动。若应用正在运行但未开启调试，KiteDock 会请求正常退出，等应用退出后再用本机随机端口（`127.0.0.1`）重新启动。若有保存提示，请在 Mac 上处理。退出超时不会强制结束进程。

`kitedock status` 可查看配对信息、调试地址和窗口状态，未配对时也能检查本机。调试端口已开启但主窗口未就绪时，请打开主窗口。只有在 Mac 上执行共享命令才会自动启动或重启应用，查看状态和刷新网页不会触发重启。按 Ctrl+C 停止共享后，正常退出并重新打开应用可关闭调试端口。

直接运行 `kitedock` 可交互式配对和选择应用。用 `kitedock control --help` 或 `kitedock device --help` 查看分组帮助。共享多个应用时用空格分隔名称。

```sh
kitedock control codex dsh
kitedock control opencode antigravity
kitedock control codex dsh opencode antigravity
kitedock control stop
```

旧版的 `kitedock codex`、`kitedock dsh`、`kitedock opencode`、`kitedock antigravity`、`kitedock start --apps dsh,codex` 和顶层配对、停止命令继续可用。`kitedock all` 和 `kitedock control all` 都只共享 Codex 和 DeepSeek Harness。

用 `kitedock device rename "工作电脑"` 给本机改名，或启动时运行 `kitedock control codex dsh --name "家里的 Mac"`。支持 1–40 个字符，可以使用中文、字母、数字、空格、点、下划线和短横线。同一账号内不能重名。设备名称与身份凭据分开保存，改名无需重新配对，不中断共享。静态密钥设备仍使用管理员配置的 ID。

网页左侧选择设备，右侧选择应用和通道，点击「开始控制」。设备列表在前台每 15 秒更新，也可以手动刷新。点击工具栏「＋」打开新连接，点通道名更换通道，确认前保留原连接。每个标签对应一台电脑上的一个应用。默认只有当前标签保持控制流，切换时断开旧连接。浏览器按账号在 localStorage 保存标签顺序、设备 ID、应用和通道，刷新后点击标签重新连接。点「断开」保留标签，点「×」移除标签。关闭当前标签时会尝试连接相邻标签。一个应用同时仅允许一个控制页面，若已有其他页面连接，点击「接管控制」会断开原页面。

点击右上角的月亮或太阳切换深浅色，浏览器记住选择，远端应用配色保持不变。点击圆形头像查看 Microsoft 返回的显示名和用户名、管理已配对电脑或退出登录。显示信息随网页会话保存在中继的 SQLite 数据库中，权限仍由微软对象 ID 决定。

工具栏每 5 秒显示一次浏览器经中继到被控客户端的往返延迟（RTT），包含连接排队时间，未计入应用渲染耗时。折叠工具栏仍可查看延迟。标签页隐藏时暂停测速，恢复后重新测量。未收到回应会显示「未测得」，请确认客户端已升级。

DOM 流连接时会显示中继连接、被控端响应和首帧接收阶段。较大的压缩首帧分块下发，每收到一块会延长等待时间，最多等待 90 秒。新版网页在接收大首帧时会定期回执，避免慢速连接上的心跳被数据阻塞而误断开。中继在内存中对大的 DOM 首帧重新压缩，不保存页面内容。控制页只在内存中保留当前桌面的一份样式表，重连时内容摘要一致即可复用，退出登录、离开网页或主动断开时清空。登录失败时请提供页面上的排查代码，避免转发回调网址。

两个通道都支持中文输入。在桌面浏览器点击远端输入框后可用本地拼音输入法选词，确认后才传输文字。客户端和中继均使用 0.11.0 或更高版本时，手机使用 DOM 流时，轻点文本框或富文本编辑区即可唤起本机键盘，轻点编辑区外收起。滑动不会唤起键盘。画面流或未识别的编辑器可先轻点远端输入框，再点工具栏的键盘图标，在独立输入框中编辑后点「插入文本」。独立输入框的回车需要单独发送。

**远端剪贴板**。在远端画面里选中文字，按 ⌘C 或 Ctrl+C，再点远端输入位置，按 ⌘V 或 Ctrl+V。操作使用被控 Mac 的系统剪贴板。也可以在控制栏的「远端剪贴板」中全选、复制、剪切、粘贴、撤销和重做。快捷键支持 ⌘ 或 Ctrl 搭配 A、C、X、V、Z，重做可用 ⌘⇧Z、Ctrl+Shift+Z 或 Ctrl+Y。独立输入框中的快捷键仍操作本机草稿。

DOM 流会显示文本框的光标和选区。多行文本框及 text、search、tel、url 类型的单行输入框支持精确定位，富文本编辑区使用远端页面的光标和选区。触屏长按后松开可选词，长按后拖动可选取一段文字。面板显示当前应用、编辑区类型和选中的字符数。只读文本可以选中复制，密码框隐藏选区信息并禁用复制和剪切。粘贴和插入文本会替换选区，焦点或选区已变化时请重新定位。

点「查看最新文本」才会将被控 Mac 当前的剪贴板文本传到控制页。可点「复制到本机」，也可点「插入草稿」编辑，再点「插入文本」。预览最多 32768 个 UTF-16 代码单元，关闭面板就清除，不记录历史。Mac 系统剪贴板可能含有其他应用复制的敏感内容。请仅向可信账号开放共享。

基础远端剪贴板需要中继网页和 Mac 客户端均为 0.13.0 或以上版本。使用选区校验和插入确认功能需要将网页和 Mac 客户端同时升级到 0.15.0 或以上版本。DOM 流会在确认远端插入后清空未改动的草稿。画面流、旧客户端或未收到确认时会保留草稿，不自动重发。请先检查远端内容，避免重复插入。

**无限画布**。点控制栏的四向箭头进入单窗口画布。点「移动」后拖动平移、滚轮缩放，再点一次即可操作远端。也可随时用鼠标中键拖动、按住 Ctrl 或 ⌘ 滚轮缩放，触屏用双指平移或捏合。点百分比适配并居中，点「×」退出。画布缩放仅调整本地显示。

打开两个或更多桌面标签后，点画布下方的「多应用」可同时查看多个应用。DOM 流和画面流可以混排。点击窗口或顶部标签切换控制，首次点击未选中的窗口只切换焦点。蓝框标出当前接收输入的窗口。已被其他页面控制的应用不会自动接管。多路实时连接会增加带宽和设备负载。再次点「多应用」或退出画布，只保留当前连接。刷新页面后默认仍为单应用。

**鼠标右键**。右键事件会发给远端应用，页面内绘制的菜单可以随画面显示。独立弹出的 macOS 菜单可能只在被控 Mac 上可见，切换画面流也不保证能显示。

点击放大镜打开「缩放与刷新」。远端应用缩放调节当前连接的窗口布局（67% 至 200%），点中间的百分比还原。断开后恢复原始布局。本地显示可选适配窗口或原始大小。遇到画面卡住，点「刷新画面」重新连接当前应用。其他桌面标签、登录和未插入的草稿保留，已发出的输入不会重放。

网页和客户端均为 0.6.0 及以上时，DOM 流在标签页隐藏后暂停画面、图片和输入，连接保留最多 90 秒。期间只保留心跳、设备状态上报和本地变更记录。回到前台时补发变化，短暂等待同步确认后才接受输入。超时、网络断开或文档失效会重新全量同步。画面流和旧客户端在标签页隐藏时直接断开，返回时重新连接。手动停止后不会自动恢复。

## 通道

- DOM 流重建无脚本的文档，首次同步全量，后续有变化才发增量。新版两端会协商压缩较大的文档包，图片分块发送，让交互更新可以穿插传输。悬停和普通纵向滚动在本地预览，随后按远端滚动位置校正。桌面端空闲时等待文档、滚动或输入等事件唤醒采集，每隔约 650 毫秒复查布局。支持滚动、悬停、光标和部分选区。外部资源、原生对话框和部分选区可能不完整。
- 0.7.0 起，DOM 流对主窗口内可见的 Canvas、iframe、webview、embed 和 object 预览补充局部 WebP 画面。最多跟踪 6 个区域，活跃时约每 300 毫秒检查一个区域，连续两轮相同后逐步降频，单个静止区域最长约 1.8 秒检查一次。有键盘或点击等操作时会提前检查，画面有变化才传输。区域内的图像文字不能直接选取。独立窗口、系统预览、受保护内容和单独合成的原生视图可能无法显示。网页无法通过此功能读取任意文件或指定截图坐标。
- 从 0.5.0 起，DOM 流支持已加载的 `<img>`，包括视口外的图片。桌面端将图片转成静态 WebP，通过 WebSocket 二进制帧发送，网页无需访问图片源站。同一连接按 SHA-256 去重，缓存命中只发 40 字节引用。缓存最多 256 项、16 MiB，断开或切换通道后清空。图片最长边限制为 2048 像素，单张编码后不超过 2 MiB。跨域图片仅尝试从当前页面已加载的资源中读取，源文件上限为 8 MiB。CSS 背景图、动图播放和无法读取的资源可切换到画面流查看。
- Codex 和 DeepSeek Harness 的画面流支持三档画质，在放大镜菜单切换。「均衡」默认使用 WebP，「流畅」降低分辨率和编码质量，「无损」使用 PNG。桌面端不支持 WebP 时回退到 PNG。新版最多同时等待四帧的回执，网络拥塞时优先保留最新画面。旧客户端继续使用单帧 PNG。请遵守所用网络和代理服务的流量及内容规则。高流量连续使用前核对 [Cloudflare 限制](https://developers.cloudflare.com/fundamentals/reference/policies-compliances/delivering-videos-with-cloudflare/)。
- 两种通道都仅控制匹配的应用主窗口。切换应用之前请核对目标，避免在远程界面处理密码和其他敏感资料。

## 安全与撤销

- 登录使用 Microsoft OIDC 授权码、一次性 state、nonce 和 PKCE。网页登录有效期为 30 天，打开控制台、返回前台、点击、滚动或输入时自动续期，续期至少间隔 5 分钟。设备轮询和连接心跳不会续期。点退出立即撤销该会话并断开控制连接。
- 使用 Compose 的持久化数据卷或将 `KITEDOCK_DB` 指向持久化文件，已完成的登录可以跨中继重启保留。SQLite 保存会话凭据的 SHA-256 摘要、应用与账号标识、显示信息及到期时间，不保存原始 Cookie 或 Microsoft 令牌。从旧版首次升级时，原来的内存会话需重新登录一次。
- 在「我的设备」中点离线电脑旁的「删除」，或在「管理设备」中点「从列表删除」，可以清理旧条目和当前浏览器中该电脑的桌面标签。配对和设备名仍保留，电脑重新连接时自动显示，也可以在头像菜单的「管理设备」中恢复显示。选择「解除配对」会撤销凭据并断开现有连接，再次接入需要重新登录。本机 `kitedock device logout` 撤销配对并删除凭据。若已从网页移除，先运行 logout 清理本机凭据再 login。撤销网页登录不会撤销设备配对。
- 旧版静态设备可继续通过 `DEVICE_KEYS` 和 `DEVICE_ACCESS` 显式授权。多用户模式必须给每台静态设备配置授权，格式为 `设备名:对象ID+对象ID`，多台设备用英文逗号分隔。迁移到 OAuth 后从环境中移除对应静态条目，保留数据库卷。不要分享密钥、令牌、部署文件或数据库。
- 直连时 TLS 在 Caddy 终止，隧道模式下在 Cloudflare 终止。终止 TLS 的服务和中继服务器管理员可以接触明文。镜像可能包含文档中屏幕外的数据。不要共享终端日志、浏览器导出、部署目录或容器环境变量。使用独立的主机名，保护 Microsoft 和 Cloudflare 账号并启用多因素认证。
- 调试端口可能让本机其他进程控制应用。使用完毕后正常退出并重新启动应用以关闭调试。客户端仅在前台运行，不安装后台服务。

## 开发与发布

`npm ci && npm test` 运行模拟桌面、授权、WebSocket 和输入边界测试。`npm start` 仅在本机回环地址启动无认证开发版，不要用隧道暴露它。NAS 使用独立的 `relay.js`，不会启动开发服务。

推送 main 会构建 CLI 制品和 GHCR 的 main 镜像。版本标签（例如 `v0.15.0`）需匹配 package.json，生成对应版本和 latest 镜像。npm 通过 [可信发布](https://docs.npmjs.com/trusted-publishers/) 绑定本仓库的 `npm.yml` 工作流。GitHub Actions 使用短期 OIDC 凭据直接发布 CLI，无需保存 npm 写入令牌。镜像版本通过 `KITEDOCK_IMAGE` 覆盖。
