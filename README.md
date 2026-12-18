# KiteDock · 鸢坞

浏览器访问自己电脑上运行的 Codex 或 DeepSeek Harness。电脑保留真实会话，NAS 负责 GitHub 登录、设备列表和连接转发。可切换电脑、应用、DOM 增量流和 PNG 画面流。桌面客户端在前台运行，通过出站 WSS 接入。云端不接收原始 CDP 指令。

**权限边界**  获准的用户能看到应用内容、输入文字、执行对话中的操作和批准请求。多用户模式按设备分配权限，列表和控制连接均由服务器校验。仅在本人拥有或明确获准的设备和网络上使用。上线前请读完下面的安全说明。

## 在 NAS 部署

需要 Docker Compose v2、Cloudflare 托管的域名、GitHub 账号。支持 Linux amd64 和 arm64。无需在路由器开放端口。

1. 下载 [compose.yaml](https://github.com/GaryChangCN/kitedock/blob/main/compose.yaml) 和 [.env.example](https://github.com/GaryChangCN/kitedock/blob/main/.env.example) 到同一私有目录。将后者复制为 `.env`，权限设为 600。
2. 在 [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/get-started/) 创建隧道，配置一个独立的公开主机名（例如 `mirror.example.org`），服务地址填 `http://relay:8080`。将隧道令牌写入 `TUNNEL_TOKEN`，将 `PUBLIC_ORIGIN` 设为 `https://mirror.example.org`，末尾不带斜杠。保留原始 Host。不要对该域名启用强制缓存、脚本重写或请求内容日志。
3. 在 [GitHub OAuth Apps](https://github.com/settings/developers) 注册自用应用。Homepage URL 填 `PUBLIC_ORIGIN` 的值。回调地址为同一来源下的 `/auth/callback`，例如 `https://mirror.example.org/auth/callback`。复制 Client ID 和生成的 Client Secret 到 `GITHUB_CLIENT_ID` 和 `GITHUB_CLIENT_SECRET`，无需开启 Device Flow。
4. 将 GitHub 登录用户名填入 `GITHUB_ALLOWED_USERS`，例如 `alice,bob`。填写个人主页地址中 github.com/ 后面的用户名，不要填写显示名称或邮箱。多人时还要在下节分配设备。空名单会阻止启动。
5. 在受控电脑上按下一节生成独立密钥。将输出的 `DEVICE_KEYS` 写入 NAS 的 `.env`。多设备用英文逗号拼接 `设备名:摘要`。不要将电脑密钥原文放在 NAS 或上传到仓库。
6. 在 NAS 部署目录执行以下命令。打开自己的 HTTPS 域名，使用 GitHub 登录。

```sh
docker compose config --quiet
docker compose pull
docker compose up -d
docker compose ps
```

## 多用户和设备授权

配置保存在 NAS 的 `.env`，也可以通过 Compose 注入同名环境变量。服务端用 GitHub OAuth 返回的 `login` 核对用户名，忽略大小写和配置中可选的 @ 前缀。用户名变更后应立即更新白名单，避免旧名被其他人注册后获得授权。如需固定身份，可改用 `GITHUB_ALLOWED_IDS` 和数字 ID 形式的设备授权，不能同时配置两种名单。

```dotenv
GITHUB_ALLOWED_USERS=alice,bob
DEVICE_KEYS=laptop:HASH_A,studio:HASH_B,shared:HASH_C
DEVICE_ACCESS=laptop:alice,studio:bob,shared:alice+bob
```

- 将每个 HASH 替换为各自电脑生成的密钥摘要。每台电脑有唯一别名和独立密钥。
- alice 只能看到 laptop 和 shared，bob 只能看到 studio 和 shared。共享设备上的每位授权用户都有完整操作权，后连接同一应用的人会接管画面和输入。
- 单用户可以省略 `DEVICE_ACCESS`，此时唯一账号拥有全部设备。多用户必须显式分配每台设备，缺项、重复设备或白名单外账号 都会阻止启动。仅加入白名单但没有分配设备的用户看到空列表。
- 更改权限时同时更新两个列表，运行 `docker compose up -d --force-recreate relay`。原会话全部失效，需要重新登录。请勿将配置文件提交到公开仓库。

## 连接电脑

Node.js 22 或更新版本。客户端内置 macOS 发现规则。不同版本的应用可能禁用调试或更改页面地址。仅共享显式选择的应用，设备名使用不含个人信息的短别名。

```sh
npm install --global https://github.com/GaryChangCN/kitedock/releases/download/v0.2.1/kitedock-0.2.1.tgz --registry=https://registry.npmjs.org
mkdir -p ~/.kitedock
chmod 700 ~/.kitedock
kitedock --generate-key --device laptop --key-file ~/.kitedock/laptop.key
```

若桌面应用未开启本地调试，先保存工作并正常退出目标应用，然后按需启动。绝不要将调试端口绑定到公网。已经运行的进程可能忽略新参数。

```sh
open -a "DeepSeek Harness" --args --remote-debugging-address=127.0.0.1 --remote-debugging-port=0
open -a Codex --args --remote-debugging-address=127.0.0.1 --remote-debugging-port=0
```

```sh
kitedock --server https://mirror.example.org --device laptop \
  --key-file ~/.kitedock/laptop.key --apps dsh,codex
```

若只共享其中一个应用，把 `--apps` 设为 `dsh` 或 `codex`。按 Ctrl+C 停止。新增设备后刷新网页。客户端离线会重试，网页在标签隐藏时断开画面和输入，恢复时重新同步。点击暂停会保持断开。相同设备和应用同时仅允许一个控制页面，后来的页面会接管。

## 通道

- DOM 流重建无脚本的文档，首次同步全量，后续有变化才发增量。支持滚动、悬停、光标和部分选区。点 T 暂停远程输入，在浏览器中选择文字。外部资源、Canvas、原生对话框和部分选区可能不完整。
- 画面流发送完整 PNG 帧，带宽消耗更高。请遵守所用网络和代理服务的流量及内容规则。高流量连续使用前核对 [Cloudflare 限制](https://developers.cloudflare.com/fundamentals/reference/policies-compliances/delivering-videos-with-cloudflare/)。
- 两种通道都仅控制匹配的应用主窗口。切换应用之前请核对目标，避免在远程界面处理密码和其他敏感资料。

## 安全与撤销

- 登录使用 GitHub OAuth 授权码、一次性 state 和 PKCE，仅读取公开身份。服务端只保留内存会话，最长 8 小时。点退出立即撤销该会话并断开控制连接。服务重启也会清空会话。
- 每台电脑一个随机密钥，服务器只保存摘要。删除相应的 `DEVICE_KEYS` 条目后执行 `docker compose up -d --force-recreate relay`。撤销最后一台设备时可直接停止服务。泄露的隧道或 OAuth 凭据需要在对应控制台轮换。
- TLS 在 Cloudflare 终止。Cloudflare、NAS 及其管理员处在信任边界内，可以接触明文。镜像可能包含文档中屏幕外的数据。不要共享终端日志、浏览器导出、部署目录或容器环境变量。使用独立的主机名，保护 GitHub 和 Cloudflare 账号并启用多因素认证。
- 调试端口可能让本机其他进程控制应用。使用完毕后正常退出并重新启动应用以关闭调试。客户端仅在前台运行，不安装后台服务。

## 开发与发布

`npm ci && npm test` 运行模拟桌面、授权、WebSocket 和输入边界测试。`npm start` 仅在本机回环地址启动无认证开发版，不要用隧道暴露它。NAS 使用独立的 `relay.js`，不会启动开发服务。

推送 main 会构建 CLI 制品和 GHCR 的 main 镜像。版本标签（例如 `v0.2.1`）需匹配 package.json，生成对应版本和 latest 镜像。首次 npm 发布用 Publish CLI 工作流的 bootstrap 选项和短期 NPM_TOKEN。之后删除密钥，在 npm 配置 [可信发布](https://docs.npmjs.com/trusted-publishers/)，指定本仓库的 `npm.yml` 并允许直接发布。后续版本标签走 OIDC。镜像版本通过 `KITEDOCK_IMAGE` 覆盖。
