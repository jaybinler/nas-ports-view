# nas-ports-view

NAS 上的 Docker 容器端口查看器。以容器方式运行，通过 Web 界面查看本机所有 Docker 容器的 **服务名 / IP 地址 / 运行状态 / 端口**。

- **host 网络模式**容器：显示该容器**当前实际监听（占用）的端口**（通过 procfs 归属）。
- 其他模式（bridge / 自定义网络等）：显示**映射到宿主机的端口**（如 `0.0.0.0:8080->80/tcp`）。
- IP 地址：host 模式显示**宿主机 LAN IP**，其他模式显示**容器内部 IP**。
- 点击 IP 地址用新标签页打开服务。host 模式使用 NAS IP 和监听端口，bridge 或自定义网络使用 NAS IP 和对外映射端口。单个 TCP 端口默认以 HTTP 打开，多个端口先选择。可用「访问设置」更改端口或切换 HTTPS，选择保存在当前浏览器。
- 配置管理员认证后，可编辑每个容器的备注（最多 20 个字符），并在 NAS 上保存、更新和分别复制容器的用户名与密码。

## 快速开始

```bash
docker compose up -d
# 浏览器访问 http://<NAS_IP>:8088
```

或使用 `docker run`：

```bash
docker run -d --name nas-ports-view \
  --network host --pid host \
  --cap-add SYS_PTRACE --cap-add DAC_READ_SEARCH \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -v nas-ports-data:/app/data \
  -e PORT=8088 \
  jaybinler/nas-ports-view:latest
```

> 注：`--network host` 下不能用 `-p` 端口映射，Web 端口通过 `PORT` 环境变量设置。

## 自定义端口

因使用 host 网络，端口由 `PORT` 环境变量决定（默认 `8088`），不用 `-p` 映射。

- **docker compose**：复制 `.env.example` 为 `.env` 改 `PORT`，或直接 `PORT=9000 docker compose up -d`。
- **docker run**：加 `-e PORT=9000`。

```bash
# 示例：改用 9000 端口
docker run -d --name nas-ports-view \
  --network host --pid host \
  --cap-add SYS_PTRACE --cap-add DAC_READ_SEARCH \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -v nas-ports-data:/app/data \
  -e PORT=9000 \
  jaybinler/nas-ports-view:latest
# 访问 http://<NAS_IP>:9000
```

## 运行所需权限（重要）

本应用需要读取宿主机进程信息以把 host 模式容器的监听端口归属到对应容器，因此需要以下权限：

| 参数 | 作用 |
|------|------|
| `--pid host` | 共享宿主机 PID 命名空间，扫描 `/proc/<pid>/fd` 将监听 socket 归属到容器进程树 |
| `--network host` | 读取宿主机 LAN IP 与宿主机监听端口表；Web 直接监听宿主端口 |
| `--cap-add SYS_PTRACE` | 读取其他进程 `/proc/<pid>/fd` 的 readlink 权限 |
| `--cap-add DAC_READ_SEARCH` | 辅助绕过部分文件权限检查 |
| 挂载 `docker.sock`（只读） | 列出容器、inspect 元数据（名称/状态/IP/网络模式/端口映射） |

**若 `SYS_PTRACE` 在你的 NAS 内核上不足**（例如启用了 `hidepid`），可改用 `privileged: true` 兜底：

```yaml
services:
  nas-ports-view:
    build: .
    network_mode: host
    pid: host
    privileged: true
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
      - nas-ports-data:/app/data
    restart: unless-stopped
volumes:
  nas-ports-data:
```

> 应用只读取 Docker 状态。能访问管理页的访客可以查看容器列表、端口并跳转。若要限制整个页面的访问范围，请在 HTTPS 反向代理或网络层设置访问控制。

## 环境变量

| 变量 | 默认 | 说明 |
|------|------|------|
| `PORT` | `8088` | Web 监听端口默认可修改 |
| `HOST_IP` | 自动探测 | 手动覆盖宿主机 LAN IP（多网卡/探测不准时使用） |
| `AUTH_KEY` | 无 | 设置编辑模式的认证密钥 |
| `DATA_DIR` | 容器内 `/app/data` | 容器备注、加密后的凭据和密钥所在目录 |
| `DOCKER_SOCKET` | `/var/run/docker.sock` | Docker socket 路径 |

## 管理员备注和凭据

1. Compose 部署在 `.env` 中设置随机的 `AUTH_KEY` 后重新创建服务。使用 `docker run` 时向容器传入同名环境变量，并挂载数据卷。升级时用 `AUTH_KEY` 替换原来的 `BASIC_AUTH` 配置。
2. 页面默认处于查看模式。点击右上方的「认证」，输入配置的密钥即可进入编辑模式。会话有效期为 8 小时，刷新可继续编辑。点击「退出编辑」或重启服务会使会话失效。
3. 在编辑模式中可以编辑备注，或点击凭据列的「设置」填写需要更新的用户名和密码。「清空凭据」删除该容器的两项凭据。
4. 使用「复制用户名」或「复制密码」后，在容器页面粘贴。建议通过 HTTPS 访问管理页。通过 NAS 的 HTTP 地址访问时，若浏览器拒绝自动复制，页面会提供重试和手动复制。

Compose 使用名为 `nas-ports-data` 的持久化卷。已有部署升级时请保留数据卷，或使用 NAS 上已有的持久目录挂载至 `/app/data`。备份时一起保留 `containers.json` 和 `credentials.key`，将备份作为敏感数据保管。重启同一个容器会保留记录，删除后重建的容器使用新 ID，需要重新填写。每个数据目录由一个查看器实例写入。

## 多架构构建

支持 `linux/amd64` + `linux/arm64`，覆盖 x86 与 ARM NAS：

```bash
docker buildx create --use --name npv-builder || docker buildx use npv-builder
docker buildx build --platform linux/amd64,linux/arm64 -t nas-ports-view:latest --push .
```

### 通过 GitHub Actions 自动构建

仓库含 `.github/workflows/docker-publish.yml`：push 到 `main` 或打 `v*` 标签时自动构建 amd64+arm64 并推送到 Docker Hub。需在仓库 **Settings → Secrets and variables → Actions** 添加：

- `DOCKERHUB_USERNAME`：Docker Hub 用户名（`jaybinler`）
- `DOCKERHUB_TOKEN`：Docker Hub 访问令牌（hub.docker.com → Account Settings → Security → New Access Token，**勿用密码**）

## 端口显示规则

| 容器网络模式 | 端口显示 | IP 显示 |
|------|------|------|
| `host` | procfs 归属的监听端口，如 `53/tcp host` | 宿主机 LAN IP |
| `bridge` / 自定义网络 | 宿主映射端口，如 `8080->80/tcp` | 容器内部 IP |
| bridge 未发布端口 | `8080/tcp 内部` | 容器内部 IP |
| `none` | - | - |
| `container:<id>` | 复用目标容器的端口/IP | 同目标容器 |
| 已停止 | - | - |

## 工作原理

1. 通过 dockerode（docker.sock）列出并 inspect 所有容器，获取名称、状态、网络模式、IP、端口映射、init PID。
2. 宿主机 LAN IP：读 `/proc/net/route` 找默认路由接口，取其 IPv4。
3. **host 模式端口归属**：
   - 解析 `/proc/net/{tcp,tcp6,udp,udp6}`，筛选 LISTEN（TCP `state=0A`、UDP 未连接）。
   - 全量扫描 `/proc/<pid>/fd/*`，建立 `socket inode -> PID` 映射。
   - 从容器 init PID 递归读 `/proc/<pid>/task/<tid>/children` 得到进程树。
   - 监听 socket 的 owning PID 落在某容器进程树内，则该端口归属此容器。

## 故障排查

- **host 模式容器端口为空**：确认容器以 `--pid host` 运行且具备 `SYS_PTRACE`（或 `privileged`）；个别 NAS 需 `privileged`。
- **宿主机 IP 探测不准**：用 `HOST_IP` 环境变量手动指定。
- **无法连接 docker.sock**：确认挂载了 `/var/run/docker.sock` 且路径正确（部分 NAS 路径不同，用 `DOCKER_SOCKET` 指定）。
- **Web 打不开**：`--network host` 模式下端口直接监听宿主机，确认 `PORT` 未被占用。

## 开发

```bash
npm install
npm test          # 单元测试（纯函数 + 临时 /proc 解析）
npm start         # 本地运行（需 Docker）
```

### 界面预览与响应式验收

```powershell
node scripts/preview.mjs
# 访问 http://127.0.0.1:19088
# 本地前端读取 http://192.168.31.6:9088/api/containers，不操作 Docker。
```

通过 `NAS_URL` 指定其他 NAS 地址，使用 `PREVIEW_PORT` 更换本地预览端口。
预览服务仅监听本机回环地址，不用于 NAS 生产部署。

- 默认页面使用 NAS 实际数据；`?fixture=edge` 验证长名称、IPv6、20 个端口及已停止应用。
- `?fixture=empty` 验证空列表；`?fixture=error` 验证首次读取失败。
- `?fixture=flaky` 首次成功、第二次扫描失败、第三次恢复，用于检查旧数据保留。
- 电脑端显示七列表格；窄屏显示应用卡片。点击应用名称查看容器名、完整网络及端口地址。
- `npm test` 包含首次渲染行结构、外部数据转义和端口显示规则回归检查。

本次浏览器验证记录见 [docs/ui-verification.md](docs/ui-verification.md)。

## License

MIT
