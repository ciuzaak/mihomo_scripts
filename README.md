# Mihomo 管理脚本

用于管理 [Mihomo](https://github.com/MetaCubeX/mihomo) 代理内核的 Shell 脚本集合。

## 环境变量

使用前需设置以下环境变量：

```bash
export MIHOMO_DIR="/root/mihomo"        # Mihomo 安装目录（必需）
export MIHOMO_LINK="https://..."        # 订阅链接（sub_mhm.sh 需要）
```

建议将以上配置添加到 `~/.bashrc` 或 `~/.zshrc` 中。

## 脚本说明

| 脚本 | 功能 |
|------|------|
| `run_mhm.sh` | 重启 Mihomo，可选清除缓存 |
| `sub_mhm.sh` | 从订阅链接更新配置并重启 |
| `update_mhm.sh` | 检查并更新 Mihomo 到最新版本 |
| `common.sh` | 公共函数库（供其他脚本调用） |

## 使用方法

### 重启 Mihomo

```bash
./run_mhm.sh           # 直接重启
./run_mhm.sh -f        # 清除缓存后重启
./run_mhm.sh --help    # 查看帮助
```

### 更新订阅配置

```bash
./sub_mhm.sh
```

> 更新失败时会自动恢复备份配置

### 更新 Mihomo 版本

```bash
./update_mhm.sh
```

> 会自动检测当前版本并与 GitHub 最新 release 对比

## 依赖

- `curl` - HTTP 请求
- `jq` - JSON 解析（update_mhm.sh 需要）
- `gunzip` - 解压（update_mhm.sh 需要）

## 文件结构

```
mihomo/
├── common.sh        # 公共函数
├── run_mhm.sh       # 重启脚本
├── sub_mhm.sh       # 订阅更新脚本
├── update_mhm.sh    # 版本更新脚本
├── config.yaml      # 配置文件
├── mihomo           # 可执行文件
└── runtime.log      # 运行日志
```
