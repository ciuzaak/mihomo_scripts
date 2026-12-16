# Mihomo Studio — External Controller & 服务端运维工作台

基于 [Mihomo](https://github.com/MetaCubeX/mihomo) API 打造的新一代现代化外部控制器与服务端运维一体化控制台。  
在完整保留原有 Shell 脚本（`run_mhm.sh`、`sub_mhm.sh`、`update_mhm.sh`）的基础上，升级为 **React 19 + Node.js/Fastify 单端口全栈应用**，提供流体脉冲视觉与趣味化触感交互体验。

## 核心能力

### 1. 社区全功能 External Controller
- **态势总览（Mission Control）**：动态粒子流网络拓扑画布、实时上/下行波形图、内核内存监控、活跃连接概览、快捷操作坞。
- **节点与代理组（Proxies & Node Arena）**：支持所有策略组切换、**并发竞速测速（带弹簧物理重排动画）**、延迟/名称/收藏/隐藏超时筛选、自定义测速 URL、Proxy Providers 流量配额进度条与到期倒计时。
- **实时连接监控（Connections Inspector）**：虚拟列表实时流、画面冻结暂停、多维过滤、连接详情抽屉（代理链面包屑）、已关闭历史连接、**Top 域名/节点/规则流量分布**、长按蓄力防误触全量断开。
- **分流规则与路由实验室（Rules & Route Lab）**：万级规则毫秒级检索、规则集合刷新、**交互式 DNS 查询与路由路径推演实验室**。
- **双源实时日志（Live Logs）**：同时支持 Mihomo API WebSocket 日志流与宿主机 `runtime.log` SSE 流（即使内核崩溃也能实时看到启动日志）。
- **交互体验**：`Light / Dark / System` 三态配色（支持跟随系统与 View Transitions 圆形波纹切换）、中英双语一键切换、原生支持 Mihomo `icon` 图片与清晰 Emoji/国旗头像、全局 `⌘K / Ctrl+K` 快捷指令面板、高危动作 **Hold-to-Confirm 长按蓄力开关**。

### 2. 服务端运维中心（原有脚本的全面进化）
- **进程与缓存控制**（升级自 `run_mhm.sh`）：启动 / 停止 / 重启 / 无中断热重载 / 清缓存重启（`-f`），升级为**精准路径匹配 PID**，不再全局 `pkill mihomo`。
- **订阅与配置中心**（升级自 `sub_mhm.sh`）：多订阅源管理（自动兼容 `MIHOMO_LINK`）、YAML 校验、**统一 Diff 预览**、自动快照备份与一键回滚、内置 CodeMirror 6 在线 YAML 编辑器。
- **内核版本升级**（升级自 `update_mhm.sh`）：GitHub Release 重定向零限流检测、SSE 实时下载/解压进度条、自动保留 `mihomo.bak` 一键回退。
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
- 所有服务端启停、清缓存、配置编辑、内核升级仅作用于独立沙箱目录 `/tmp/mihomo-sandbox`，**对宿主真实 `/root/mihomo` 零影响**。

```bash
chmod +x studio.sh
./studio.sh start-sandbox
# 访问 http://<服务器IP>:9099
```

### 3. 正式切换为生产模式
确认体验无误后，指定环境变量启动生产模式：

```bash
export MIHOMO_DIR="/root/mihomo"
export MIHOMO_API_URL="http://127.0.0.1:9090"
export MIHOMO_LINK="https://..."         # 可选：自动导入默认订阅
export PANEL_SECRET="your-strong-secret" # 建议外网暴露时开启访问鉴权
export PORT=9099

./studio.sh start-prod
```

## 原有 CLI 脚本
仓库根目录保留了原有的 [run_mhm.sh](run_mhm.sh)、[sub_mhm.sh](sub_mhm.sh)、[update_mhm.sh](update_mhm.sh) 与 [common.sh](common.sh)，仍可按原方式在命令行直接使用。
