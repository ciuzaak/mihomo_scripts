# Mihomo Studio — External Controller & 服务端运维工作台

基于 [Mihomo](https://github.com/MetaCubeX/mihomo) API 打造的新一代现代化外部控制器与服务端运维一体化控制台。  
在完整保留原有 Shell 脚本（`run_mhm.sh`、`sub_mhm.sh`、`update_mhm.sh`）的基础上，升级为 **React 19 + Node.js/Fastify 单端口全栈应用**，提供流体脉冲视觉与趣味化触感交互体验。

## 核心能力

### 1. 社区全功能 External Controller
- **态势总览（Mission Control）**：动态粒子流网络拓扑画布、实时上/下行波形图、内核内存监控、活跃连接概览、快捷操作坞。
- **节点与代理组（Proxies & Node Arena）**：支持所有策略组切换、**`URLTest` / `Fallback` 组临时固定与一键解除固定（Unfix）**、**并发竞速测速**、延迟/名称/收藏/隐藏超时/显示隐藏组筛选、自定义测速 URL 与超时、切换节点自动断开旧连接、Proxy Providers 批量更新、健康检查与流量配额进度条。
- **实时连接监控（Connections Inspector）**：虚拟列表实时流、画面冻结暂停、多维过滤、**按筛选结果批量断开**、连接详情抽屉（代理链面包屑）、已关闭历史连接、**Top 域名/节点/规则/来源设备流量分布**、长按蓄力防误触全量断开。
- **分流规则与路由实验室（Rules & Route Lab）**：万级规则毫秒级检索与类型/策略筛选、规则临时禁用/启用、**规则集合一键全部更新**、**基于本地 `rules/` 规则集与 DNS 解析的交互式路由推演实验室**。
- **双源实时日志（Live Logs）**：同时支持 Mihomo API WebSocket 日志流与宿主机 `runtime.log` SSE 流，支持虚拟滚动、正/倒序切换与内核 `log-level` 一键同步。
- **交互体验**：`Light / Dark / System` 三态配色（支持跟随系统与 View Transitions 圆形波纹切换）、中英双语一键切换、原生支持 Mihomo `icon` 图片与清晰 Emoji/国旗头像、真实 API 在线状态灯与退出登录入口、全局 `⌘K / Ctrl+K` 快捷指令面板。

### 2. 服务端运维中心（原有脚本的全面进化）
- **在线零中断刷新与进程控制**（升级自 `run_mhm.sh`）：通过 Mihomo API 一键刷新全部规则集、更新 GEO & ASN 数据库并清空 DNS/Fake-IP 缓存，实时展示 `Country.mmdb` / `ASN.mmdb` / `rules/` 文件大小与更新时间；精准路径匹配 PID 的启停与无中断热重载，并将强制清缓存重启（`-f`）收纳为高级故障恢复手段。
- **订阅与配置中心**（升级自 `sub_mhm.sh`）：多订阅源管理（增删改、自动兼容 `MIHOMO_LINK`）、**一键更新并热重载**、可选 YAML Diff 预览、自动快照备份与一键回滚、内置 CodeMirror 6 在线 YAML 编辑器（自动同步已固定的持久化内核开关）。
- **内核版本升级与运行参数**（升级自 `update_mhm.sh`）：GitHub Release 重定向零限流检测、SSE 实时下载/解压进度条、自动保留 `mihomo.bak` 一键回退；支持持久化开关与即时内核运行参数（`tun.enable`、`log-level`）管理。
- **单端口安全代理与访问鉴权**：通过 `PANEL_SECRET` 一键启用控制台密钥锁，后端透传 `:9090` API 并自动注入 `MIHOMO_SECRET`，避免直接暴露 Mihomo API 端口。

## 快速开始

### 1. 安装依赖与构建
```bash
npm run install:all
npm run build
```

### 2. 安全沙箱模式试运行（推荐首次体验）
默认启动为 `OPS_MODE=sandbox` 且开启 `READ_ONLY_PROXY=true`：
- 可安全查看实时 Mihomo 的节点、连接、规则、流量和日志（只读保护拦截任何可能中断当前网络的写操作）。
- 所有服务端启停、清缓存、配置编辑、内核升级仅作用于独立沙箱目录 `~/.mihomo-studio/sandbox`（可用 `SANDBOX_DIR` 指定私有目录，Linux 下需当前用户所有、权限 `0700`，禁止符号链接），**对宿主真实 `/root/mihomo` 零影响**。

```bash
chmod +x studio.sh
./studio.sh start-sandbox
# 访问 http://127.0.0.1:9099
```

### 3. 正式切换为生产模式
先停止沙箱面板，再指定环境变量启动生产面板。切换模式或更改端口和密钥时，都需要先停止原面板。此操作只停止 Studio。

```bash
./studio.sh stop
export MIHOMO_DIR="/root/mihomo"
export MIHOMO_API_URL="http://127.0.0.1:9090"
export MIHOMO_LINK="https://..."         # 可选：自动导入默认订阅
# 默认仅监听 127.0.0.1，远程监听时必须设置密钥
read -rs -p '面板密钥 ' PANEL_SECRET
export PANEL_SECRET
# export HOST=0.0.0.0
export PORT=9099

./studio.sh start-prod
```

远程使用建议通过 SSH 隧道或 HTTPS 反向代理访问。反向代理需保留浏览器的 Host（含非默认端口），支持 WebSocket 升级，并关闭 SSE 缓冲。浏览器通过同源 HttpOnly Cookie 访问，脚本可使用 Authorization Bearer 请求头。URL 中的 token 不再用于鉴权。

### 持久化内核设置

在「进程与运行参数」中切换 `allow-lan`、`ipv6`、`unified-delay` 或 `tcp-concurrent`，保存成功后该项会标为「已固定」。Studio 会把选择写入 `config.yaml`，并在下次预览和应用订阅时保留它。未固定的开关继续跟随订阅。面板启动和查看设置时不会改写配置。

- 点某一项的「恢复默认」或「全部恢复订阅默认」即可取消固定，采用最近一次成功应用的订阅值。升级后首次更新订阅前，以首次修改前的配置为准。订阅缺少某项时，恢复会移除该字段，交由 Mihomo 使用内核默认值。
- 生产模式需要可写且能访问内核 API。切换统一延迟会热重载整个配置，其余开关通过内核 API 即时应用。关闭允许局域网连接可能使 Docker 映射的代理端口无法访问。
- `$MIHOMO_DIR/.mihomo-studio/runtime-flags.json` 只记录这四项的默认值和已固定值。持久化容器数据时请保留该目录和 `config.yaml`。存在此文件时，`sub_mhm.sh` 使用同一套合并逻辑，须在运行脚本的环境中提供 Node.js 和已构建的服务端。
- `GET /api/ops/runtime-flags` 返回当前配置、默认值和固定项。向同一路径发送 `PATCH`，用布尔值固定开关，用 `null` 取消固定。例如 `{"ipv6":null}` 只恢复 IPv6。

### 停机修复与并发编辑

- 内核停机时，在订阅或配置编辑页勾选「只写入配置文件」，即可保存修改、应用订阅或恢复快照。确认文件无误后再手动启动内核。未勾选时仍会尝试热重载，应用失败会回滚。重启或清缓存重启前，Studio 先用生产内核校验当前配置。
- 恢复前先点击对应快照的 Diff。预览后若当前文件或备份发生变化，请重新预览。`GET /api/ops/config/backups/:name/diff` 返回的 `digest` 需要随恢复请求提交。
- 配置编辑器会检测其他窗口保存的更改。遇到冲突时，先复制当前草稿，再刷新配置并合并需要保留的修改。脚本调用 `PUT /api/ops/config` 时，应将最初 `GET /api/ops/config` 返回的 `digest` 作为 `baseDigest` 一并提交。缺少版本会返回 428，版本不符会返回 409。
- Studio 后台脚本和内核进程管理需要 Linux 及可用的 `/proc`。后台脚本依赖 `flock`（util-linux）串行执行启停操作，在停止前会校验 Node 入口、系统启动标识和进程启动时间。其他系统可用 `npm start` 在前台运行面板。
- 当仓库兼作运行目录时，Git 默认忽略根目录下未列入项目清单的文件。请把订阅、节点缓存和密钥保留在源码和测试目录以外。添加新的根目录项目文件时，需要同时更新 `.gitignore`。

### 运维接口变更

- 提交升级使用 `POST /api/ops/update`，请求体为 `{}` 或含 `version` 的 JSON。收到 202 后，用返回的 `id` 订阅 `GET /api/ops/update/stream?id=...`。进度仅保留当前或最后一次任务，断开连接不会取消任务。运维操作冲突时返回 409。
- 订阅更新支持直接一键调用 `POST /api/ops/subscriptions/apply`（传入 `id` 或 `url`），也支持先调用 `POST /api/ops/subscriptions/preview` 查看 Diff 后再携带 `digest` 校验提交。环境订阅只保留在内存中。
- 浏览器的写操作须通过 `X-Studio-Instance` 携带 `/api/auth/status` 返回的 `instanceId`。切换实例后刷新页面，确认环境再执行操作。该标识只用于检测切换，不能代替鉴权。
- 生产环境下，配置在替换前通过 Mihomo 的 `-t` 校验。启用了 HTTP 控制器的内核启动后会检查 API 就绪状态，请同步配置 `MIHOMO_API_URL` 与 `MIHOMO_SECRET`。未启用 HTTP 控制器时仅检查进程能否持续运行两秒。升级和回退需要预留同一文件系统下的暂存及备份空间。请只启动一个 Studio 实例管理同一目录，操作期间避免同时执行 CLI 修改该目录。

### 回归测试

使用 Node.js 22.15+ 或 24。完整进程测试需 Linux、Git、Bash、可执行的临时目录及 C 编译器 `cc`。测试会创建临时目录和模拟内核，不需要真实 Mihomo 或订阅。

```bash
npm test
npm run typecheck
npm run build
# 在 Linux 上可选用真实内核副本验证重启、订阅更新和恢复，测试仅使用临时目录和本地测试订阅
MIHOMO_TEST_BINARY=/path/to/mihomo npm test
# 运行构建产物的浏览器回归，默认使用本机 Chrome，可指定 Chromium 或 Edge 的可执行文件
BROWSER_PATH=/usr/bin/chromium npm run test:browser
```

## 原有 CLI 脚本（无 Controller 环境友好，优先走 Mihomo API）
仓库根目录保留并升级了 [run_mhm.sh](run_mhm.sh)、[sub_mhm.sh](sub_mhm.sh)、[update_mhm.sh](update_mhm.sh) 与 [common.sh](common.sh)：
- `MIHOMO_DIR` 未设置时默认脚本所在目录。CLI 仅自动连接本机回环地址，监听通配地址时使用 127.0.0.1。连接其他地址请显式指定可信的 `MIHOMO_API_URL`。使用环境变量 `MIHOMO_SECRET` 时，若订阅更改控制器地址，也需显式指定该 URL。
- 清缓存仅移除常用 GEO 数据文件和当前 HTTP 规则集的自动生成缓存，保留手写规则、显式指定的路径和符号链接。CLI 缺少 Node.js 或未执行 `npm run build:server` 时会保留规则目录并提示原因。
- `./run_mhm.sh --refresh`（`-u`）：通过 Mihomo API 零中断刷新全部规则集/代理集、更新 GEO/ASN 并清理 DNS/Fake-IP 缓存；另支持 `--reload`、`--status`、`--start`、`--stop`、`-f|--flush`。
- `./sub_mhm.sh [--restart] [--refresh]`：下载后先通过 `mihomo -t` 校验再备份替换，优先走 API 无中断热重载并在失败时自动还原。
- `./update_mhm.sh [-y|--yes] [--check] [--rollback]`：自动识别架构，升级前预检 `-v` 与 `-t`，备份 `mihomo.bak` 并在启动失败时自动回滚。
