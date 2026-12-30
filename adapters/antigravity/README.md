# Agent Feedback Kit · Antigravity 宿主适配器

这是 **Agent Feedback Kit 的独立 Google Antigravity 宿主适配器**，包名为
`antigravity-agent-feedback-kit`。它将仓库统一的 2 个便携式 Skills
（`context-guard`、`failure-review`）打包为原生 Antigravity
插件，并通过原生 `hooks.json` 将 Context Guard `hook.cjs` 接入 Antigravity 的模型生命周期（默认关闭周期性打断 `periodicCheckSteps: 0`）。

需求存储、新增、替换、撤销、核验、恢复和审计全部由上游 Context Guard
（`guard.cjs` / `hook.cjs`）完成，本适配器不重复实现需求管理逻辑，不维护第二份需求清单，
不引入跨 Agent 协作或任务交接机制。

## 组件与边界

从完整仓库安装。源码中的 `runtime.mjs` 指向同仓库 `adapters/dsh/runtime.mjs` 的通用脚本执行模块。安装器将该模块本身复制进插件，安装后不依赖源码目录、DSH 宿主或其配置。项目模式忽略全局 `ANTIGRAVITY_AFK_CONFIG` 覆盖，防止无意读取其他项目的脚本授权。

- `bridge.mjs`：读取 Antigravity 自有配置（默认 `~/.gemini/config/agent-feedback-kit.json`）；
  以当前 Node 可执行文件（不经 shell）启动明确授权的 JavaScript hook；解析 Codex 风格输出；
  处理超时、输出大小限制与失败放行。
- `hook-runner.mjs`：Antigravity 原生 `hooks.json` 的命令入口。读取 Antigravity 的
  camelCase stdin JSON，映射 `SessionStart`、`PreInvocation`、`Stop`，管理按会话隔离的
  轻量状态（周期步数、防重复注入键、Stop 防循环标记），并输出严格符合 Antigravity
  protojson 协议的 JSON。
- `bin/install.mjs`：将仓库中的 3 个 Skills、适配器运行时以及原生 `plugin.json` /
  `hooks.json` 组装安装到 Antigravity 插件目录，并调用 `setup.mjs` 写入授权配置。
- `bin/setup.mjs`：创建或更新 `<antigravity-home>/agent-feedback-kit.json`，支持自定义
  `periodicCheckSteps`、启用/停用与显式授权脚本路径。
- `bin/uninstall.mjs`：安全移除已安装的 Antigravity 插件目录（可选清理配置与诊断目录）。
- `test/`：桥接、Hook 协议适配、周期核对、安装/配置器与真实 Context Guard 端到端集成测试。

**隔离承诺**：
- 不读取、不修改 `~/.codex/hooks.json`、`~/.dsh/` 或 `~/.gemini/config/config.json`。
- 不修改仓库中其他宿主适配器或 `install.cjs` / `guard-setup.cjs`。
- 插件内 `hooks.json` 使用相对命令 `node ./adapter/hook-runner.mjs`，配置内优先保存相对路径，
  不硬编码任何本机绝对路径。
- 仅执行 `authorizedScripts` 中显式列出的 JS 脚本，不经 shell，不解析任意命令字符串。

## 环境要求

- Node.js `>= 20`（需在 `PATH` 中可通过 `node` 调用）。
- 支持原生插件（`plugin.json` + `hooks.json`）的 Google Antigravity。

## 安装

以下安装和管理命令均从完整的 `agent-feedback-kit` 仓库根目录执行。仅在可信的项目中启用插件，安装前检查脚本和配置。

### 1. 全局安装（推荐）

```sh
node adapters/antigravity/bin/install.mjs
```

安装器会完成两件事：
1. 生成并写入 `~/.gemini/config/plugins/agent-feedback-kit/`（包含 `plugin.json`、
   `hooks.json`、`adapter/` 以及仓库里的 3 个 `skills/`）。
2. 写入 `~/.gemini/config/agent-feedback-kit.json`，保留已有授权，并添加本次安装的
   `plugins/agent-feedback-kit/skills/context-guard/scripts/hook.cjs`，默认开启每 15 次
   模型调用的周期性轻量核对。

可先用 `--dry-run` 预览将写入的文件：

```sh
node adapters/antigravity/bin/install.mjs --dry-run
```

### 2. 安装到单个项目

```sh
node adapters/antigravity/bin/install.mjs --project /path/to/my-project
```

项目安装使用 `<project>/.agents/plugins/agent-feedback-kit/` 和 `<project>/.agents/agent-feedback-kit.json`。项目管理命令也要加上相同的 `--project` 参数。省略参数会操作全局插件。不要在同一项目重复启用两份插件。

```sh
node adapters/antigravity/bin/setup.mjs --project /path/to/my-project --disable
node adapters/antigravity/bin/uninstall.mjs --project /path/to/my-project --dry-run
```

项目脚本和授权配置都可能随代码更新而变化，启用前检查来源。请将本地诊断目录 `.agents/agent-feedback-kit/`、个人配置和 `work/tasks/` 排除在版本控制外。升级旧项目版时，请检查全局配置，手动移除旧的项目脚本授权。`--skip-setup` 只跳过配置写入，已有授权仍生效。

### 3. 覆盖更新

先备份自定义插件文件。`--force` 会覆盖同名文件，确认后再执行。

```sh
node adapters/antigravity/bin/install.mjs --force
```

已有配置文件中的自定义 `periodicCheckSteps`、`enabled` 等字段会被保留。

## 配置

调整周期或开关不会恢复已撤销的脚本授权。如需重新授权，请使用 `setup.mjs --guard-script <已审核的脚本路径>`，项目模式需同时指定 `--project`。

配置文件路径：`$ANTIGRAVITY_HOME/agent-feedback-kit.json`（默认
`~/.gemini/config/agent-feedback-kit.json`，也可通过环境变量 `ANTIGRAVITY_AFK_CONFIG` 指定）。

典型内容：

```json
{
  "enabled": true,
  "periodicCheckSteps": 15,
  "authorizedScripts": [
    "plugins/agent-feedback-kit/skills/context-guard/scripts/hook.cjs"
  ]
}
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 设为 `false` 时所有 Hook 立即跳过（无需重启 Antigravity）。 |
| `authorizedScripts` | `[]` | 显式授权的 JS 脚本路径列表。相对路径相对于配置文件所在目录解析，支持 `~`。 |
| `periodicCheckSteps` | `15` | 周期性轻量核对间隔（轮内后续模型调用次数）。设为 `0` 完全关闭周期核对。 |
| `defaultTimeoutSec` | `10` | 单个授权脚本的超时秒数（超时放行并尝试终止脚本）。 |
| `maxOutputBytes` | `262144` | 单个授权脚本 stdout 上限（256 KiB）；超出视为截断失败并放行。 |
| `diagnostics` | `true` | 是否向 `<antigravity-home>/agent-feedback-kit/diagnostics.jsonl` 追加元数据日志。 |

也可以通过 CLI 快速修改配置（下一次 Hook 触发即生效，无需重启）：

```sh
# 修改周期核对为每 10 次模型调用
node adapters/antigravity/bin/setup.mjs --periodic-steps 10

# 关闭周期核对（保留每轮首次核对和 Stop 提醒）
node adapters/antigravity/bin/setup.mjs --periodic-steps 0

# 临时停用 Hook
node adapters/antigravity/bin/setup.mjs --disable

# 重新启用 Hook
node adapters/antigravity/bin/setup.mjs --enable
```

## Antigravity 生命周期映射

| Antigravity 事件 | 传给 `hook.cjs` 的 `hook_event_name` | 行为与输出映射 |
| --- | --- | --- |
| `SessionStart` | `SessionStart`（`source: "startup"`） | 仅在新会话首次触发时运行（重复事件去重）；若有输出，经 `injectSteps[].systemMessage` 注入。 |
| `PreInvocation`（`invocationNum === 0`） | `UserPromptSubmit`（`prompt: lastUserInput`） | 每轮首次模型调用核对有效需求，同时重置周期计数和 Stop 锁；同一步重复触发去重；经 `injectSteps[].systemMessage` 注入。 |
| `PreInvocation`（`invocationNum > 0`） | `UserPromptSubmit`（`prompt: ""`, `periodic: true`） | 轮内收到的模型调用事件累计达到 `periodicCheckSteps`（默认 15）时触发一次轻量核对并清零计数；未达阈值直接快速返回 `{}`，不启动子进程。 |
| `Stop` | `Stop`（`stop_hook_active`） | 仅在正常结束（`NO_TOOL_CALL` 或省略）时检查；首次有待验需求时返回 `{"decision":"continue","reason":"..."}` 续行一步；同一轮再次 Stop 时传 `stop_hook_active: true` 并在适配器侧强制放行（返回 `{}`）。 |

## 会话隔离、防重复、超时与异常放行

- **会话隔离**：状态文件优先保存在 Antigravity 提供的 `<artifactDirectoryPath>/scratch/.agent-feedback-kit-state.json`（按会话目录天然隔离）；未提供时回退到 `$PLUGIN_DATA/state/session-<id>.json` 或 `<antigravity-home>/agent-feedback-kit/state/session-<id>.json`。不同会话的 `modelSteps`、去重键、Stop 锁和 Context Guard 的 `work/tasks/guard-<session_id>/intent.json` 均完全隔离。
- **防重复注入**：`SessionStart` 按会话去重；`PreInvocation` 按 `(initialNumSteps, hash(lastUserInput))` 或 `(initialNumSteps, invocationNum)` 去重。
- **Stop 防循环**：同时检查 Antigravity 的 `continuationActive`、`executionNum > 1` 和本适配器记录的 `stopLatched`；遇到 `USER_CANCELED`、`ERROR`、`MAX_INVOCATIONS` 等非正常终止原因时直接放行，绝不强行续行。
- **超时与异常放行**：脚本缺失、非零退出、超时、非法 JSON、stdout 超过 `maxOutputBytes` 或 stdin 异常均记入诊断并输出 `{}`（退出码 0），超时后放行。
- **诊断隐私**：`diagnostics.jsonl` 仅记录事件名、状态、运行数、文本条数、耗时、步数等元数据，绝不写入用户提示词、需求正文或 Hook 输出正文。

## 无法支持的能力说明

- **无原生 `PreCompact` / 压缩后 `SessionStart(compact)` 事件**：Antigravity 的 `hooks.json` 目前提供 `SessionStart`、`PreToolUse`、`PostToolUse`、`PreInvocation`、`PostInvocation`、`Stop`，未暴露上下文压缩前/后的生命周期事件。因此无法像 Codex 或原生 DSH 那样在压缩瞬间自动触发 `PreCompact` 与 `source: "compact"` 恢复；作为替代，本适配器通过每轮首次 `PreInvocation` 和默认每 15 次模型调用的周期性核对持续兜底，同时 `context-guard` 技能指引模型在阶段结束和可预见压缩前主动执行 `progress`。
- **同步阻塞执行**：Antigravity 的 command hook 为同步执行，因此本适配器在未达周期阈值或禁用时采用零子进程快速返回路径，并默认对授权脚本施加 10 秒超时限制。

## 验证

调用序号可以跳跃。周期以实际收到的事件计数，连续重复且具有相同 `initialNumSteps` 和 `invocationNum` 的事件只计一次。授权列表为空时跳过会话状态读写，避免在首次授权前占用去重标记。

在完整仓库根目录运行以下测试。测试模拟宿主事件并调用真实 Guard 脚本，不能据此判断真实对话的需求遗漏率。

```sh
npm --prefix adapters/antigravity test
```

## 停用与卸载

- **仅关闭周期核对**：运行 `node adapters/antigravity/bin/setup.mjs --periodic-steps 0` 或在 `agent-feedback-kit.json` 中将 `periodicCheckSteps` 设为 `0`。
- **仅停用 Hook（保留 Skills）**：运行 `node adapters/antigravity/bin/setup.mjs --disable` 或在 `agent-feedback-kit.json` 中将 `enabled` 设为 `false`，立即生效无需重启。
- **整包停用插件**：在 Antigravity 的 **Customizations / Plugins** 页面关闭 `agent-feedback-kit` 开关（实时生效，不会修改原仓库）。
- **卸载插件**：
  ```sh
  # 仅移除插件目录（保留配置以便日后重装）
  node adapters/antigravity/bin/uninstall.mjs

  # 移除插件目录及适配器配置/诊断目录
  node adapters/antigravity/bin/uninstall.mjs --purge-config
  ```
  卸载不会删除项目中的 `work/tasks/` 需求记录，也不会影响 `~/.codex/`、`~/.dsh/` 或其他 Antigravity 插件。
