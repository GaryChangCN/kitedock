# 公网中继与 Microsoft 登录

[返回 README](../README.md) · [English](public.en.md)

## 部署前准备

Mac 主动通过 WSS 连接中继。浏览器也连接中继，Mac 所在网络无需开放入站端口。中继能接触画面和输入，请部署在可信主机上。

### 在 NAS 部署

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

若镜像站不可用，可将 [.env.example](../.env.example) 末尾对应的官方源配置复制到 `.env` 并取消注释，再执行 `docker compose pull` 和 `docker compose up -d`。已有 `KITEDOCK_IMAGE` 等配置会覆盖默认地址，切回国内镜像站时请移除这些覆盖项。

### 独立服务器部署

NAS 和云主机运行完全相同的镜像。独立服务器也可沿用上面的隧道方案。若希望通过公网直连，将域名的 A 或 AAAA 记录指向主机，准备 TCP 80 和 443 端口供 Caddy 使用。采用 [compose.direct.yaml](https://github.com/GaryChangCN/kitedock/blob/main/compose.direct.yaml) 和同一份配置模板，保留 Microsoft 和 PUBLIC_ORIGIN 设置，省略 TUNNEL_TOKEN。不要同时启动两个入口或将 8080 直接暴露到公网。

```sh
docker compose -f compose.direct.yaml config --quiet
docker compose -f compose.direct.yaml up -d
```

两种部署都使用名为 kitedock-data 的 Compose 数据卷。迁移前停止旧 relay 并备份整个卷，新主机按原权限恢复到新项目的同名卷，保留原域名、OAuth 应用和白名单。确认旧实例停止后再切换 DNS。不要用 `docker compose down -v`，删除卷会丢失设备登记。更换域名需要同步修改 Microsoft 回调地址、PUBLIC_ORIGIN 并重新登录客户端。

### 通过 GitHub Actions 更新服务器

已运行 Compose 的 Linux 主机可选用 [Deploy relay](../.github/workflows/deploy.yml) 更新 relay。支持 Azure OIDC 和 SSH，保留服务器上的登录配置和数据卷。发布后自动部署默认关闭。配置、手动触发、Agent 命令及回滚见 [部署指南](../deploy/README.md)。

### 邮箱白名单与一次性邀请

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

## 安全与撤销

- 登录使用 Microsoft OIDC 授权码、一次性 state、nonce 和 PKCE。网页登录有效期为 30 天，打开控制台、返回前台、点击、滚动或输入时自动续期，续期至少间隔 5 分钟。设备轮询和连接心跳不会续期。点退出立即撤销该会话并断开控制连接。
- 使用 Compose 的持久化数据卷或将 `KITEDOCK_DB` 指向持久化文件，已完成的登录可以跨中继重启保留。SQLite 保存会话凭据的 SHA-256 摘要、应用与账号标识、显示信息及到期时间，不保存原始 Cookie 或 Microsoft 令牌。从旧版首次升级时，原来的内存会话需重新登录一次。
- 在「我的设备」中点离线电脑旁的「删除」，或在「管理设备」中点「从列表删除」，可以清理旧条目和当前浏览器中该电脑的桌面标签。配对和设备名仍保留，电脑重新连接时自动显示，也可以在头像菜单的「管理设备」中恢复显示。选择「解除配对」会撤销凭据并断开现有连接，再次接入需要重新登录。本机 `kitedock device logout` 撤销配对并删除凭据。若已从网页移除，先运行 logout 清理本机凭据再 login。撤销网页登录不会撤销设备配对。
- 旧版静态设备可继续通过 `DEVICE_KEYS` 和 `DEVICE_ACCESS` 显式授权。多用户模式必须给每台静态设备配置授权，格式为 `设备名:对象ID+对象ID`，多台设备用英文逗号分隔。迁移到 OAuth 后从环境中移除对应静态条目，保留数据库卷。不要分享密钥、令牌、部署文件或数据库。
- 直连时 TLS 在 Caddy 终止，隧道模式下在 Cloudflare 终止。终止 TLS 的服务和中继服务器管理员可以接触明文。镜像可能包含文档中屏幕外的数据。不要共享终端日志、浏览器导出、部署目录或容器环境变量。使用独立的主机名，保护 Microsoft 和 Cloudflare 账号并启用多因素认证。
- 调试端口可能让本机其他进程控制应用。使用完毕后正常退出并重新启动应用以关闭调试。macOS 配对后会启用登录自启的后台服务，可用 `kitedock service stop` 停止并禁用。
