# KiteDock · 鸢坞

浏览器访问自己电脑上运行的 Codex 或 DeepSeek Harness。电脑保留真实会话，NAS 负责 GitHub 登录、设备列表和连接转发。可切换电脑、应用、DOM 增量流和 PNG 画面流。桌面客户端在前台运行，通过出站 WSS 接入。云端不接收原始 CDP 指令。

**权限边界**  获准的用户能看到应用内容、输入文字、执行对话中的操作和批准请求。多用户模式按设备分配权限，列表和控制连接均由服务器校验。仅在本人拥有或明确获准的设备和网络上使用。上线前请读完下面的安全说明。

## 在 NAS 部署

需要 Docker Compose v2、Cloudflare 托管的域名、GitHub 账号。支持 Linux amd64 和 arm64。无需在路由器开放端口。

1. 下载 [compose.yaml](https://github.com/GaryChangCN/kitedock/blob/main/compose.yaml) 和 [.env.example](https://github.com/GaryChangCN/kitedock/blob/main/.env.example) 到同一私有目录。将后者复制为 `.env`，权限设为 600。
2. 在 [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/get-started/) 创建隧道，配置一个独立的公开主机名（例如 `mirror.example.org`），服务地址填 `http://relay:8080`。将隧道令牌写入 `TUNNEL_TOKEN`，将 `PUBLIC_ORIGIN` 设为 `https://mirror.example.org`，末尾不带斜杠。保留原始 Host。不要对该域名启用强制缓存、脚本重写或请求内容日志。
3. 在 [GitHub OAuth Apps](https://github.com/settings/developers) 注册自用应用。Homepage URL 填 `PUBLIC_ORIGIN` 的值。回调地址为同一来源下的 `/auth/callback`，例如 `https://mirror.example.org/auth/callback`。复制 Client ID 和生成的 Client Secret 到 `GITHUB_CLIENT_ID` 和 `GITHUB_CLIENT_SECRET`，勾选 **Enable Device Flow** 并保存。
4. 将 GitHub 登录用户名填入 `GITHUB_ALLOWED_USERS`，例如 `alice,bob`。填写个人主页地址中 github.com/ 后面的用户名，不要填写显示名称或邮箱。空名单会阻止启动。
5. 在 NAS 部署目录执行以下命令。打开自己的 HTTPS 域名，使用 GitHub 登录。

```sh
docker compose config --quiet
docker compose pull
docker compose up -d
docker compose ps
```

两份 Compose 默认通过南京大学镜像站拉取 KiteDock，通过 DaoCloud 拉取 cloudflared 或 Caddy。镜像按上游多架构清单的 SHA-256 摘要固定，`latest` 标签变化不会自动升级。升级时请同步更新标签和摘要。

若镜像站不可用，可将 [.env.example](.env.example) 末尾对应的官方源配置复制到 `.env` 并取消注释，再执行 `docker compose pull` 和 `docker compose up -d`。已有 `KITEDOCK_IMAGE` 等配置会覆盖默认地址，切回国内镜像站时请移除这些覆盖项。

## 独立服务器部署

NAS 和云主机运行完全相同的镜像。独立服务器也可沿用上面的隧道方案。若希望通过公网直连，将域名的 A 或 AAAA 记录指向主机，准备 TCP 80 和 443 端口供 Caddy 使用。采用 [compose.direct.yaml](https://github.com/GaryChangCN/kitedock/blob/main/compose.direct.yaml) 和同一份配置模板，保留 GitHub 和 PUBLIC_ORIGIN 设置，省略 TUNNEL_TOKEN。不要同时启动两个入口或将 8080 直接暴露到公网。

```sh
docker compose -f compose.direct.yaml config --quiet
docker compose -f compose.direct.yaml up -d
```

两种部署都使用名为 kitedock-data 的 Compose 数据卷。迁移前停止旧 relay 并备份整个卷，新主机按原权限恢复到新项目的同名卷，保留原域名、OAuth 应用和白名单。确认旧实例停止后再切换 DNS。不要用 `docker compose down -v`，删除卷会丢失设备登记。更换域名需要同步修改 GitHub 回调地址、PUBLIC_ORIGIN 并重新登录客户端。

## 登录和连接电脑

使用 Node.js 22 或更高版本。内置 macOS 应用发现规则。请先在网页用 GitHub 登录确认服务器可用。管理员只维护 NAS 的白名单，例如 `GITHUB_ALLOWED_USERS=alice,bob`。修改白名单后用对应的 Compose 文件重建 relay，新加电脑无需改配置。

```sh
npm install --global kitedock@0.3.1 --registry=https://registry.npmjs.org
kitedock --version
kitedock login --server https://mirror.example.org --device laptop
kitedock status
```

首次登录时，终端显示一次性验证码。在 [GitHub 设备验证页](https://github.com/login/device) 输入该码，核对 OAuth 应用的所有者和当前 GitHub 账号。只确认自己发起的请求，不要把验证码发送给他人。macOS 自动打开浏览器，可加 `--no-open` 改为手动打开。可省略 `--device` 使用随机别名。同一账号下使用不同的设备名。

NAS 根据 GitHub 返回的登录名核对白名单，通过后用账号数字 ID 和白名单身份绑定电脑。即使另一个人后来取得相同用户名，也无法访问旧设备。用户改名后请更新白名单并重新配对。不同用户可以在各自的账号下使用相同设备名。服务器保存设备凭据摘要和归属，GitHub 访问令牌只用于读取身份。

本机 `~/.kitedock/device.json` 保存该设备专属凭据，不要复制到其他电脑。每个本地用户一次绑定一台服务器。登录后需在前台显式启动共享。

若桌面应用未开启本地调试，先保存工作并正常退出目标应用，然后按需启动。绝不要将调试端口绑定到公网。已经运行的进程可能忽略新参数。

```sh
open -a "DeepSeek Harness" --args --remote-debugging-address=127.0.0.1 --remote-debugging-port=0
open -a Codex --args --remote-debugging-address=127.0.0.1 --remote-debugging-port=0
```

```sh
kitedock start --apps dsh,codex

```

若只共享其中一个应用，把 `--apps` 设为 `dsh` 或 `codex`。按 Ctrl+C 停止。新增设备后刷新网页。客户端离线会重试，网页在标签隐藏时断开画面和输入，恢复时重新同步。点击暂停会保持断开。相同设备和应用同时仅允许一个控制页面，后来的页面会接管。

## 通道

- DOM 流重建无脚本的文档，首次同步全量，后续有变化才发增量。支持滚动、悬停、光标和部分选区。点 T 暂停远程输入，在浏览器中选择文字。外部资源、Canvas、原生对话框和部分选区可能不完整。
- 画面流发送完整 PNG 帧，带宽消耗更高。请遵守所用网络和代理服务的流量及内容规则。高流量连续使用前核对 [Cloudflare 限制](https://developers.cloudflare.com/fundamentals/reference/policies-compliances/delivering-videos-with-cloudflare/)。
- 两种通道都仅控制匹配的应用主窗口。切换应用之前请核对目标，避免在远程界面处理密码和其他敏感资料。

## 安全与撤销

- 登录使用 GitHub OAuth 授权码、一次性 state 和 PKCE，仅读取公开身份。网页会话只保存在内存中，最长 8 小时。点退出立即撤销该会话并断开控制连接。服务重启也会清空会话。
- 在网页工具栏选择「设备」，可查看本账号的在线和离线电脑、远程移除配对并断开现有控制连接。本机 `kitedock logout` 撤销配对并删除凭据。若已从网页移除，先运行 logout 清理本机凭据再 login。撤销网页登录不会撤销设备配对。
- 旧版静态设备可继续通过 `DEVICE_KEYS` 和 `DEVICE_ACCESS` 显式授权。多用户模式必须给每台静态设备配置授权。迁移到 OAuth 后从环境中移除对应静态条目，保留数据库卷。不要分享密钥、令牌、部署文件或数据库。
- TLS 在 Cloudflare 终止。Cloudflare、NAS 及其管理员处在信任边界内，可以接触明文。镜像可能包含文档中屏幕外的数据。不要共享终端日志、浏览器导出、部署目录或容器环境变量。使用独立的主机名，保护 GitHub 和 Cloudflare 账号并启用多因素认证。
- 调试端口可能让本机其他进程控制应用。使用完毕后正常退出并重新启动应用以关闭调试。客户端仅在前台运行，不安装后台服务。

## 开发与发布

`npm ci && npm test` 运行模拟桌面、授权、WebSocket 和输入边界测试。`npm start` 仅在本机回环地址启动无认证开发版，不要用隧道暴露它。NAS 使用独立的 `relay.js`，不会启动开发服务。

推送 main 会构建 CLI 制品和 GHCR 的 main 镜像。版本标签（例如 `v0.3.1`）需匹配 package.json，生成对应版本和 latest 镜像。npm 通过 [可信发布](https://docs.npmjs.com/trusted-publishers/) 绑定本仓库的 `npm.yml` 工作流。GitHub Actions 使用短期 OIDC 凭据直接发布 CLI，无需保存 npm 写入令牌。镜像版本通过 `KITEDOCK_IMAGE` 覆盖。
