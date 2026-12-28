# 一分钟安装和诊断

面向首次安装，要求 Node.js 20+。在已审查的仓库根目录运行。命令写入当前用户的宿主目录，对该宿主打开的项目生效。Hook 可能接收用户输入，在任务目录保存需求。请先预览并确认路径。

```sh
node bin/afk.cjs init --host codex --dry-run
node bin/afk.cjs init --host codex
node bin/afk.cjs doctor --host codex
```

仅一个宿主配置目录存在时可以省略 `--host`。零个或多个目录存在时请指定目标。自定义环境变量需使用绝对路径。同一台机器可以对不同宿主分别执行。三个技能和脚本都会复制到宿主目录，清空 npx 缓存不会删掉它们。

| 参数 | 默认位置 | 安装后还需做什么 |
|---|---|---|
| `codex` | `$CODEX_HOME` 或 `~/.codex` | 重启后运行 `/hooks`，审查并信任四个命令。详见 [Codex 指引](../CONTEXT-GUARD.md) |
| `dsh` | `$DSH_HOME` 或 `~/.dsh` | 在目标 profile 的插件管理器中注册打印出的本地 bundle 目录。新会话查看加载记录，详见 [DSH 指引](../adapters/dsh/README.md) |
| `agy` | `$ANTIGRAVITY_HOME` 或 `~/.gemini/config` | 重启 Antigravity，审查插件权限。自定义 `ANTIGRAVITY_AFK_CONFIG` 时使用[适配器安装器](../adapters/antigravity/README.md) |

## 检查和移除

```sh
node bin/afk.cjs status --host codex
node bin/afk.cjs doctor --host codex
node bin/afk.cjs uninstall --host codex --dry-run
node bin/afk.cjs uninstall --host codex
```

- `status` 核对当前版本的文件和安装收据。缺少安装时显示 Not installed，混合、残缺或被改动的文件返回失败。
- `doctor` 额外在临时目录用已安装的脚本创建一条合成要求，并验证 SessionStart 能恢复它。通过只表示本机文件和核心脚本可用。宿主是否启用、是否正常触发和模型是否遵守要求需在真实会话中观察。
- 重复执行同版 `init` 会核对已安装内容。遇到旧版本、已有配置、手工安装或目录链接冲突时停止。保留自己的设置，按上表的宿主指引手动合并。升级前可用原安装包执行卸载。
- `uninstall` 只移除与本版本逐字节一致、且有匹配收据的受管文件。保留目录、任务记录和用户其他文件。DSH 请先在相应 profile 取消 bundle 注册。操作期间请关闭宿主，避免并发写配置。

## 直接使用 GitHub 发布包

先从 [GitHub Release](https://github.com/xxyy-123/agent-feedback-kit/releases/tag/v1.0.0) 下载 `agent-feedback-kit-1.0.0.tgz` 并核对 SHA-256。下面的命令使用本地文件，无需登录 npm 注册表。

```sh
npx --yes --package=./agent-feedback-kit-1.0.0.tgz agent-feedback-kit init --host codex --dry-run
```

## 从本地 npm 包运行

在仓库根目录运行以下命令。无需把包发布到 npm 即可核对可执行入口。

```sh
npm pack --ignore-scripts
npx --yes --package=./agent-feedback-kit-1.0.0.tgz agent-feedback-kit init --host dsh --dry-run
```

本版通过 GitHub 分发。本工具没有运行时 npm 依赖。
