# 更新现有的 KiteDock 服务器

先按[部署说明](../README.md)启动服务。工作流只替换 Compose 中的 `relay` 镜像，不初始化主机，不传送登录密钥，不更新 Caddy 或隧道。适用于已运行的 Linux、Bash、flock、Docker Compose v2 环境。工作目录内需有独立的 `.env` 和 Compose 文件，使用默认项目名，不要依赖终端额外导出的变量。`KITEDOCK_IMAGE` 应为单行配置。

## 触发

在 GitHub Actions 的 **Deploy relay → Run workflow** 选择 `main`。输入已发布版本如 `0.5.0`，也可输入 `sha-` 加完整提交哈希。留空会使用当前 main 提交，需等同一提交的 **Test and build** 成功，确保 GHCR 中已有公开镜像。可选填 `digest` 限制预期的多架构清单摘要。

有仓库写权限的维护者或 Agent 可在克隆目录中使用 GitHub CLI。

```sh
gh workflow run deploy.yml --ref main -f version=0.5.0
gh run list --workflow deploy.yml --limit 3
gh run watch RUN_ID --exit-status
```

部署 job 与构建 job 分开运行。需要检查 **Deploy relay** 自己的结果。推送 `vX.Y.Z` 会发布同版本的中继镜像和 npm 包。只更新网页服务时使用 `web-vX.Y.Z`，保留 CLI 包版本。两种标签共用镜像版本号，发布时请选择尚未使用的新版本。

把仓库 Actions 变量 `AUTO_DEPLOY` 设为 `true` 后，两种标签构建并通过镜像冒烟测试时，Actions 将用该版本和构建摘要触发 main 上的部署。普通 main 推送只构建。删除变量可关闭自动部署。

## 首次设置

在仓库 Settings → Environments 创建 `production`，仅允许 `main` 分支部署。保护 main、发布标签及工作流修改权限。可添加审批人，注意启用后无人值守部署将等待批准。仅信任能修改这些文件或发布镜像的人。部署身份可在服务器上执行高权限命令。公开仓库的 Actions 日志、输入和运行记录可见，切勿将私人信息填到版本、摘要或仓库文件中。

环境变量 `DEPLOY_TARGET` 必填，可选 `azure` 或 `ssh`。`DEPLOY_DIR` 默认 `/opt/kitedock`，`COMPOSE_FILE_NAME` 默认 `compose.yaml`，直连版按实际名称可设为 `compose.direct.yaml`。目录和文件名仅支持字母、数字、下划线、点和连字符，目录用绝对路径。每个仓库使用自己的公开 `ghcr.io/OWNER/REPO` 镜像，Fork 后需自行发布和配置。

### Azure

创建单独的用户分配托管身份，按 [GitHub OIDC 指南](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-azure) 建立联合凭据。签发者 `https://token.actions.githubusercontent.com`，受众 `api://AzureADTokenExchange`，主体限定到本仓库的 `production` 环境。使用以下命令检查仓库的 [OIDC 主体格式](https://docs.github.com/en/actions/reference/security/oidc)，启用不可变 ID 时用返回的 `sub_claim_prefix` 加 `:environment:production`。传统默认主体是 `repo:OWNER/REPO:environment:production`。

```sh
gh api 'repos/{owner}/{repo}/actions/oidc/customization/sub'
```

将角色分配限定在目标 VM，允许 `Microsoft.Compute/virtualMachines/read` 和 `Microsoft.Compute/virtualMachines/runCommand/action`。确认 Linux VM Agent 可用。[Run Command](https://learn.microsoft.com/en-us/azure/virtual-machines/linux/run-command) 默认以高权限运行。不要授予订阅级 Contributor。把下列值放入 production 的 Environment secrets。

- `AZURE_CLIENT_ID` 是部署托管身份的客户端 ID，与网页 OAuth 应用分开。
- `AZURE_TENANT_ID` 和 `AZURE_SUBSCRIPTION_ID` 分别对应 Azure 目录和订阅。
- `AZURE_RESOURCE_GROUP` 和 `AZURE_VM` 对应资源组和虚拟机名。

### SSH

在 production 的 Environment secrets 设置 `SSH_HOST`、`SSH_USER`、`SSH_KEY`（独立部署私钥）、`SSH_KNOWN_HOSTS`（经可信渠道核对的完整主机公钥行），可选 `SSH_PORT`，默认 22。非标准端口使用 `[host]:port` 格式的 known_hosts 条目。部署账号必须能直接运行 Docker 并写入部署目录。只对信任的部署账号开放网络访问，Docker 权限通常等同于主机管理员权限。不要在公开仓库上将生产主机注册为自托管 runner。

## 验证和恢复

脚本加锁检查原服务，在拉取新镜像后按摘要写入配置，更新 relay 并在容器内检查登录页返回 200、匿名设备请求返回 401 和运行镜像 ID。检查失败会尝试恢复原配置和原镜像，并将任务标为失败。成功后仍需检查公网域名、TLS 和实际登录。重启会断开连接并清除 Web 会话。需要主动回退时，重新部署已知可用版本。升级前备份数据卷，脚本不回滚数据库迁移。主机断电或进程被强杀时需人工检查 `.env`、工作目录中的 `.deploy.*` 和 `docker compose ps`，不要把私密配置或原始日志贴到公开 Issue。
