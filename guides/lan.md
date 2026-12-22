# 配对码模式部署指南

[返回 README](../README.md) · [English](lan.en.md)

配对码模式使用一个共享访问密码和一次性设备码，适合个人在可信局域网使用。Mac 和浏览器都连接你的中继。无需域名、OAuth、隧道或公网入口。中继可以和投屏应用运行在同一台 Mac，也可以放在常开的 NAS 上。

> **访问密码只负责登录。** 默认 HTTP 和 WS 传输未加密，能观察或改写网络流量的人可能获取密码、设备凭据、会话画面和输入。仅在可信且隔离的网络使用，限制防火墙来源，不要做公网端口转发。所有知道密码的人都能操作全部已配对设备。多人隔离或跨网络使用请选[公网中继](public.md)。

## 在 Mac 上启动

需要 Node.js 24，或支持直接加载 [Node SQLite](https://nodejs.org/api/sqlite.html) 的 Node.js 22.13+。使用 `npm install -g kitedock@latest` 安装 0.16.0 或以上版本，运行 `kitedock relay pairing`。也可以直接运行源码，保留现有全局 CLI。

```sh
git clone https://github.com/GaryChangCN/kitedock.git
cd kitedock
npm ci
npm run pairing
```

保留终端。如果只有一个可用的内网 IPv4 地址，程序会自动选用它，默认端口为 8080。终端打印访问地址和随机密码。多网卡、VPN 或端口占用时可以手动指定，地址必须属于中继主机。

```sh
LAN_IP=192.168.1.20 LAN_PORT=9080 npm run pairing
```

已安装支持配对码的 CLI 时，直接运行 `kitedock relay pairing`，也可指定 `kitedock relay pairing 192.168.1.20`。按 Ctrl+C 停止中继。设备记录保存在 `~/.kitedock/lan.sqlite`。如需固定密码，可由私密环境变量 `KITEDOCK_ACCESS_PASSWORD` 提供 12–128 个字符的独立密码。未指定时每次启动会生成新密码。

## Docker Compose

在 NAS 或 Linux 上使用 Docker Compose v2，在完整仓库根目录构建。为中继分配固定内网 IP，确保浏览器和 Mac 都能访问该地址。下面的命令新建私有配置文件。请把示例 IP 换成主机实际地址，已有文件请直接编辑。

```sh
umask 077
test -e .env.lan || printf 'LAN_IP=192.168.1.20\nLAN_PORT=8080\nKITEDOCK_ACCESS_PASSWORD=%s\n' "$(openssl rand -hex 20)" > .env.lan
docker compose --env-file .env.lan -f compose.lan.yaml config --quiet
docker compose --env-file .env.lan -f compose.lan.yaml up -d --build
docker compose --env-file .env.lan -f compose.lan.yaml ps
```

在私密编辑器中查看 `.env.lan` 里的密码。[局域网 Compose](../compose.lan.yaml) 只把服务发布到指定 IP，使用独立项目和数据卷。修改密码后重新运行 `up -d`。更新代码后用 `up -d --build`。用 `down` 停止，保留数据卷。请勿在公开日志中输出完整配置。

## HTTPS 反向代理

配对码是认证方式。默认的内网 HTTP 监听也可以换成 HTTPS 反向代理。以下为示例，请换成自己的域名，准备有效证书并保留请求的 Host、Origin 和 WebSocket 升级头。

```sh
PAIRING_ORIGIN=https://pair.example.org kitedock relay pairing
```

此时中继只监听本机 `127.0.0.1:8080`。在同一主机用反向代理终止 TLS 并转发到该地址。浏览器和 Mac 均使用 `https://pair.example.org`。HTTPS 保护传输，但持有密码的人仍能操作同一组设备。需要公网按账号授权时推荐 [Microsoft OAuth](public.md)。

自建服务可显式设置 `KITEDOCK_AUTH=pairing`、`PUBLIC_ORIGIN`、`KITEDOCK_DB` 和 `KITEDOCK_ACCESS_PASSWORD`。使用独立配置和数据卷。默认认证方式为 Microsoft OAuth。快捷命令 `kitedock relay lan` 和 `npm run lan` 继续可用。

## 配对和投屏

1. 在被控 Mac 使用同一份源码，进入仓库目录并安装依赖。在第二个终端运行以下命令，把地址换成中继的完整地址，保留 `http://` 和端口。安装过对应 CLI 可将 `node cli.js` 换成 `kitedock`。

   ```sh
   node cli.js device login http://192.168.1.20:8080 --name "家里的 Mac"
   ```

2. 在自动打开的 `/pair` 页面输入访问密码和终端显示的 8 位码。已登录只需输入配对码。码在 5 分钟内有效，只能使用一次。加 `--no-open` 可在手机上手动打开终端提示的地址。只确认自己发起的请求。
3. 终端出现 `Paired` 后，先保存工作，再执行 `node cli.js control codex dsh`。只投一个应用时只填一个名称。保留中继和投屏两个进程，保持 Mac 唤醒。
4. 手机打开同一个中继地址，用访问密码登录即可选设备和应用。以后启动投屏可直接执行第 3 步。中继重启后网页需重新登录，设备配对继续有效。

每个系统用户在 `~/.kitedock/device.json` 中保存一份配对。**从公网切换到局域网会使使用旧配对的投屏停止**。依赖这条连接时不要切换，先准备独立访问方式。仅启动中继不会改动配对。

## 排查

- 打不开页面时，检查当前 Wi‑Fi、路由器客户端隔离、防火墙和监听地址。手机上的 `127.0.0.1` 指向手机自己。使用中继的实际内网 IP，直接用 HTTP 时勿用 `0.0.0.0` 或域名代替。
- 提示登录失败时，确认密码来自当前中继。过多尝试会暂时限流，请等待一分钟。配对码过期后重新执行设备登录。设备名称已被使用时，换名或在网页解除旧配对。
- 设备显示离线时，确认投屏进程仍在运行。地址变化后需要重新配对，建议为中继设置 DHCP 地址保留。
- HTTP 页面可能无法[写入本机剪贴板](https://developer.mozilla.org/en-US/docs/Web/API/Clipboard/writeText)。可手动选择预览文本复制，或将内容插入输入草稿。应用内部的远端复制粘贴不依赖这一权限。
- 更换访问密码并重启会结束所有网页登录。已配对 Mac 的设备凭据仍有效，要禁止它重新加入，请在「管理设备」里解除配对。
