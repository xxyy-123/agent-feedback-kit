# Agent Feedback Kit · DSH 宿主适配器

这是 **Agent Feedback Kit 的独立 DeepSeek Harness（DSH）宿主适配器**，包名为
`dsh-agent-feedback-kit`。它把已经安装的 Context Guard hook 接到 DSH 的模型生命周期上；
需求存储、新增、替换、撤销、核验、恢复和审计仍由 Context Guard 自己完成，本适配器不维护
第二份任务状态。

从适配器 **0.3.0** 起，DSH 默认采用**按需启用**：只有当前会话在项目里实际创建了
`work/tasks/guard-<session_id>/intent.json`，才启动 Context Guard Hook。普通短问答不会再因为
“已加载插件”而收到通用提醒，也不会为此启动子进程；长任务一旦建档，原有的每轮核对、15 步兜底、
压缩恢复和 Stop 防循环保持不变。

## 组件与边界

- `host.js`：DSH Cordis 插件（`apply(ctx)`），映射生命周期、投递消息、隔离会话、限制 Stop 循环。
- `bridge.js`：读取 DSH 自有配置；以当前 Node/Electron-as-Node 可执行文件直接启动明确授权的
  JavaScript hook；解析 Codex 风格输出；失败放行。无运行时依赖，不导入 `@deepseek-ai/*`。
- `cordis.patch.yml`：向 DSH 插入 `agent-feedback-kit` 宿主插件。
- `bin/setup.mjs`：为当前用户写 `$DSH_HOME/agent-feedback-kit.json`，只授权指定 Context Guard
  `hook.cjs`，位于 DSH home 内时保存相对路径，外部脚本保存绝对路径。
- `test/`：桥接、插件生命周期、周期检查、安装器和真实 Context Guard 脚本集成测试。

适配器**不读取也不迁移** `~/.codex/hooks.json`，不自动执行任何 Codex hook，不修改
`billion-context` 或 Context Guard 的源码。只有 `$DSH_HOME/agent-feedback-kit.json` 中
`authorizedScripts` 明确列出的脚本才会运行，且必须以当前运行时可直接执行的 `.js`/`.cjs`/`.mjs`
文件存在；不经过 shell，不支持 command 字符串、matcher 或 hook 类型配置。每个授权脚本在每个
受支持事件上都会收到同一份 stdin JSON，由脚本自己决定是否输出；未配置脚本时不执行任何东西。

## 环境要求

- DSH：已安装并支持 Cordis 宿主插件/bundle 的版本；本适配器在 DSH `0.3.0-rc.5` 上开发与验证。
- Node 运行时：`>= 20`（DSH 桌面版以 Electron 承载时，子进程自动设置 `ELECTRON_RUN_AS_NODE=1`）。
- Context Guard skill 已安装到 DSH 可发现的位置，例如 `$DSH_HOME/skills/context-guard/`
  （可为链接）或 `~/.agents/skills/context-guard/`；其中须包含 `scripts/hook.cjs` 和 `scripts/guard.cjs`。

## 安装

1. **准备技能**。已有全局 Context Guard 时可直接复用。否则在仓库根目录运行
   `node install.cjs dsh ../my-project`，把路径换成项目根目录。新开会话后用
   `/context-guard` 确认技能可见。仅手动使用时到此即可。

2. **将本目录作为本地 DSH bundle 安装**：在 DSH 的插件管理界面选择从本地目录安装，或使用你所用
   DSH 版本的等效本地 bundle 安装入口。`package.json` 的 `dsh.bundle.patch` 会应用
   `cordis.patch.yml`。安装成功的一种表现是 profile 的 `package.json` 依赖出现
   `"dsh-agent-feedback-kit": "link:<本目录>"`、`dsh.profile.bundles` 包含包名，且插件管理器结果
   的 `application` 为 `applied`。若使用 `link:` 安装，移动本目录后需重新安装。

3. **授权 Context Guard hook**：在适配器目录执行（安装后可执行 `npm run setup`）：

   ```sh
   node bin/setup.mjs
   ```

   上述命令适用于全局安装。仅安装项目技能时，请在可信的工具包仓库根目录运行
   `node adapters/dsh/bin/setup.mjs --guard-script skills/context-guard/scripts/hook.cjs`。
   授权对整个 DSH 配置生效，脚本会接收用户输入。只授权自己控制且已审核的路径，更新后重新审查，避免重复授权多份 Guard。

   未指定路径时默认查找 `$DSH_HOME/skills/context-guard/scripts/hook.cjs`，其次
   `~/.agents/skills/context-guard/scripts/hook.cjs`。也可明确指定或配置另一个 DSH home：

   ```sh
   node bin/setup.mjs --guard-script /path/to/context-guard/scripts/hook.cjs
   node bin/setup.mjs --dsh-home /path/to/dsh-home
   ```

   `--guard-script` 必须指向存在的文件；找不到时退出码 1 且不写坏原配置。重复运行保留其他字段、
   去重授权列表并在必要时移除废弃的 `hooksFile`。它写入 `$DSH_HOME/agent-feedback-kit.json`
   （Windows 上在 DSH home 内保存为 `skills/context-guard/scripts/hook.cjs` 这样的正斜杠相对路径）。

4. 打开一个 DSH 会话。配置和授权文件在生命周期事件上重新读取，修改无需重启 DSH（但首次把
   适配器装入 profile 是否需重载由 DSH 插件管理器决定）。成功加载会在
   `$DSH_HOME/agent-feedback-kit/diagnostics.jsonl` 写入 `event: "plugin/loaded"`。

## 配置

文件：`$DSH_HOME/agent-feedback-kit.json`（默认 `~/.dsh/agent-feedback-kit.json`），由
`setup` 生成的典型内容：

```json
{
  "enabled": true,
  "requireGuardState": true,
  "authorizedScripts": [
    "skills/context-guard/scripts/hook.cjs"
  ],
  "periodicCheckSteps": 15
}
```

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | `false` 时所有生命周期处理器直接跳过；配置在事件上重读。 |
| `requireGuardState` | `true` | 仅当**当前 agent 会话**已有 `work/tasks/guard-<session_id>/intent.json` 时才启动 Hook；`false` 恢复 0.2.x 的始终运行行为。非布尔值会记配置问题并回退到 `true`。 |
| `authorizedScripts` | `[]` | 显式授权的 JS 脚本路径数组。`~` 展开到用户目录；相对路径相对配置文件所在目录解析；Windows 比较不区分大小写并去重。 |
| `periodicCheckSteps` | `15` | 周期兜底核对间隔（模型步骤）；`0` 关闭兜底。必须是整数，否则忽略并记配置问题。 |
| `defaultTimeoutSec` | `10` | 每次脚本运行的墙钟超时秒数，超时会终止子进程树；必须为有限正数。 |
| `maxOutputBytes` | `262144`（256 KiB） | stdout 上限；超出即视为该脚本本次失败并丢弃其输出。stderr 最多收 64 KiB，仅诊断不注入。 |
| `diagnostics` | `true` | 是否追加 JSONL 诊断。 |

`setup` 会写入 `0600` 权限，并在已有配置上保留未知字段和其他设置。也可手工编辑，但请只授权
你信任的脚本：它继承 DSH 进程的系统权限、环境变量，并能看到 DSH 传入的会话 id、工作目录和
真实用户提示内容。

### 按需启用解决什么问题

DSH 的会话通常会长期复用，而旧的 DSH 适配器会在每个真实用户输入、每个会话结束以及每 15 个
模型步骤上执行授权脚本。即使只是“改个错别字”或与 Context Guard 无关的短对话，实际安装了
`hook.cjs` 也会返回静态使用说明，于是上下文里会多出一条用户角色的 Hook 提醒。

- `requireGuardState: true`（省略该字段也使用 `true`）把**当前会话自己的真实记录文件**作为
  opt-in 边界。适配器只检查该文件的路径与文件元数据（用于识别记录代际），不解析、不缓存、
  不恢复需求正文；记录内容仍完全由 Context Guard 管理。另一会话的 id 不同，不能借当前会话的记录启用。
- 没有记录时 `SessionStart`、`UserPromptSubmit`、周期兜底、`PreCompact`/压缩恢复和 `Stop` 都不
  启动授权脚本，也不注入任何 Hook 消息；模型仍可从 DSH 的 Skill 目录正常加载
  `context-guard`，或由用户显式调用它。**该模式不再由 Hook 在首轮替模型做首次提醒**；若需要
  这个行为，可显式设为 `false`，或让守卫记录在进入长任务前存在。
- 子会话即使与父会话共享 `session_id` 也不会因父会话记录而启用：`header.origin === "subagent"`
  直接静默；这与 `hook.cjs` 对带 `agent_id` 事件的拒绝规则一致，同时省去无用的子进程。
- 记录存在后，本版保持原有行为：每个真实用户输入检查一次，每 `periodicCheckSteps` 个模型步骤
  兜底一次，Stop 仍最多续行一次。删除/归档本会话记录后，下一个生命周期事件起立即静默；
  之后重建记录就是一个新代际，不会复活旧要求。要彻底暂停 Hook 仍可设置 `enabled: false`。
- 每次由适配器投递的 Hook 消息都携带产生它时的记录代际（`source.recordRevision`）。删除并重建、
  或记录被改写使代际变化时，适配器会从 live inbox 撤回尚未 claim 的旧消息，并在下一
  `agent/pre-step` 过滤 DSH 已 claim 的旧消息；已经启动但尚未返回的 SessionStart、Stop、
  压缩前/后 Hook 也会在 await 返回后重新核对代际。代际只覆盖本适配器的消息，不能撤回模型
  已经在该次调用里读过的历史。被撤回的旧 Stop 不计入新代际本轮的续行配额；压缩恢复则在第一个
  await 前一次性 claim 全部待投递项，避免 timer 与 pre-step 重复投递同一份恢复文本。脚本失败、
  无输出和 `requireGuardState: false` 的旧行为不变。
  DSH 在 pre-step 结果没有任何消息时会直接结束本轮，因此“释放续行配额”只保证之后再次进入 Stop
  时不被旧代际占用，不保证同一 turn 会主动重新运行 Stop；下一轮或下一条真实用户消息会恢复核对。
- 该开关是 **DSH 适配器本地配置**，不写入共享 `SKILL.md`，不改变 `guard.cjs`/`hook.cjs`，
  也不改变 Codex 或 Antigravity 的适配器。

## DSH 生命周期映射

| DSH 事件 | 传给授权脚本的 `hook_event_name` | 行为 |
| --- | --- | --- |
| `agent/created` | `SessionStart` | 仅在当前会话已启用 Guard 时运行；`source` 取 DSH 创建来源（如 `startup`）；输出随下一个模型调用进入上下文，不唤醒 agent。 |
| `agent/pre-step` 的 `enter` 决策且包含真实用户消息 | `UserPromptSubmit` | 仅 `role: "user"` 且 `source.kind === "user"` 的消息；`prompt` 为文本。运行上下文、工具结果、插件消息不会触发。 |
| 上述步骤经过配置的模型步骤数后 | `UserPromptSubmit`（周期兜底） | `prompt: ""`、`periodic: true`，并记录 `phase: "periodic"`；不是伪造用户输入。 |
| `session/event` 的 `compaction/start` | `PreCompact` | 原生压缩开始时运行；`turn === null` 为 `manual`，否则 `auto`。 |
| `session/event` 的 `compaction/end`（成功） | `SessionStart` | `source: "compact"`；与预压缩输出合并去重后交给下一个模型调用。失败的压缩不投递恢复消息。 |
| `agent/turn-stopping` | `Stop` | 首次带 `stop_hook_active: false`；`decision: "block"` 的 `reason` 和 `systemMessage` 经一次 `agent.steer()` 续一步。 |

以上 Hook 调用均受 `enabled` 与 `requireGuardState` 控制；未启用时不启动子进程。输入是单个 JSON 对象：至少含 `session_id`、`cwd`、`hook_event_name`；子会话
（`header.origin === "subagent"`）另带 `agent_id`。脚本在 DSH 的会话工作目录下运行，环境额外有
`DSH_AGENT_FEEDBACK_KIT=1`。仅支持上述四种事件。

输出从 `hookSpecificOutput.additionalContext`（其 `hookEventName` 必须匹配当前事件）、
`systemMessage`，以及 `Stop` 的 `decision: "block"` 的 `reason` 提取；输出按调用去重，包装成
带 `[agent-feedback-kit hook output: ...]` 标记的 `<system-reminder>` 用户角色消息，并带
`source.kind = "agent-feedback-kit"` 等元数据，因此不会被再次当成真实用户提示触发。

## 周期性兜底与 `billion-context`

以下兜底只对已启用 Guard 的当前会话生效。`billion-context` 等压缩引擎可能不发出 DSH 原生 `compaction/start` / `compaction/end`，因此
原生 `PreCompact` 和压缩后恢复在这些会话中收不到事件。适配器保留 `billion-context`，不修改其
源码、不关闭它，并增加周期核对兜底：

- 仅当某次 `agent/pre-step` 的 `enter` 决策成功、没有真实用户消息、没有待投递的原生压缩恢复时，
  `modelSteps` 才加 1；因此不会按每个工具调用都重复核对。
- 达到 `periodicCheckSteps`（默认 **15**，实验性默认值）时，在本次进入决策里用
  `hook_event_name: "UserPromptSubmit"` 再调用一次已授权的真实 Context Guard `hook.cjs`；
  输出以 `phase: "periodic"` 注入，然后计数归零。即使脚本失败/超时/无输出，计数也归零，等待下
  一个间隔，不在失败时重试。
- 真实用户消息或原生压缩恢复本身是核对机会：当步直接走正常 `UserPromptSubmit`/恢复路径并清零
  周期计数，不在同一步再额外做周期注入。若关闭兜底（`0`），计数保持为 0。
- **由 Context Guard 脚本决定内容**：适配器不解析或缓存需求，不把旧需求写回；已撤销的条件因其
  `status` 被 `hook.cjs` 过滤而不再出现在输出里。注意 `hook.cjs` 在记录存在但有效条件为 0 时仍会
  返回静态使用说明，所以“撤销后不再注入”指不再注入已撤销的需求 id/正文；脚本自己的通用提示可能
  仍在，这是保留上游逻辑的结果。
- 周期注入与正常核对同样受脚本输出大小、超时、失败放行控制。注入是每条间隔最多一次，避免每个
  工具步骤重复注入完整需求；`maxOutputBytes` 不应设置得过大。

## 失败放行、超时、循环与会话隔离

- 脚本缺失、无法启动、非零退出、超时、stdout 非法 JSON、stdout 超过 `maxOutputBytes`、不支持
  的事件等，只记诊断并使该次 hook 无输出；不会拒绝或阻塞模型调用。超时即放行并尝试结束脚本，无法保证所有后代进程退出。
- 每个授权脚本独立运行并结算错误；多个脚本的输出去重后合并。返回的 AbortSignal 已中止时会跳过
  启动脚本；中止不会把已拒绝的 pre-step 决策变成接受。
- `Stop` 双重防循环：首次以当前 `turn` 为键允许一次续行；同一 turn 再次询问时向脚本传
  `stop_hook_active: true`，且即使第三方脚本忽略该字段，适配器也不会再次 steer。新的真实用户
  消息会清除当前 turn 的 Stop 限制；尚未投递就被删除/替换记录撤回的旧 Stop 也会释放该配额。
- 状态按 agent 会话分别保存；同一工作目录下的另一个会话不会读取前一会话的需求，Context Guard
  根据 `session_id` 定位自己的 `work/tasks/guard-<session_id>/intent.json`。脚本是独立子进程，
  记录文件损坏也不会导致插件崩溃。`agent/disposed` 与 `dispose` 会清理内存状态和定时器。
- 诊断：`$DSH_HOME/agent-feedback-kit/diagnostics.jsonl`。`plugin/loaded` 记录版本、授权脚本数量、
  周期步数及 `requireGuardState`；`hook` 记录事件、状态、运行数量、文本条数、耗时、是否截断、`stop_hook_active` 或周期
  `phase`/`everyModelSteps`/`modelSteps` 等元数据。诊断不记录提示词正文或 hook 输出正文。

## 验证

在完整仓库的 `adapters/dsh/` 目录运行测试。测试模拟 DSH 宿主事件并调用实际插件和脚本：

```sh
npm test
# 等价于：
node --test test/bridge.test.mjs test/plugin.test.mjs test/periodic.test.mjs test/setup.test.mjs test/context-guard.integration.test.mjs
```

覆盖内容：

- `bridge.test.mjs`：只看 DSH 自有配置、默认不授权、去重、路径解析、脚本 stdin/环境/cwd 精确输入、
  输出解析、非零/非法输出/超大输出/超时/缺失脚本放行、Stop 两阶段与防重复、禁用状态。
- `plugin.test.mjs`：真实 `apply(ctx)` 生命周期；启动、真实用户核对、工具步骤不重复、原生自动/手动
  压缩 PreCompact+恢复、失败压缩静默、Stop 循环边界、prompt 重置、诊断不含正文、禁用与 dispose。
- `on-demand.test.mjs`：默认按需启用；无记录时不启动 Hook/注入/续行，建档后正常核对与兜底，
  删除记录后立即静默；子会话不能用父会话记录启用；不消费或缓存需求内容；记录删除/重建时
  撤回或过滤旧 inbox 消息，慢 UserPromptSubmit/SessionStart/Stop/压缩恢复不得跨越代际投递；
  撤回旧 Stop 释放新代际的续行配额，并发待投递的压缩恢复不会被重复 claim。
- `periodic.test.mjs`：默认 15 步触发、前 14 步不触发、连续两个间隔、可配置 3 步、真实用户消息与
  压缩恢复抢占并重置、Stop 联合、`0` 完全关闭。
- `setup.test.mjs`：自动发现 DSH skill、相对路径、保留设置、去重授权、迁移 `hooksFile`、坏配置不
  覆盖、CLI 帮助/退出码。
- `context-guard.integration.test.mjs`：通过适配器驱动真实 `hook.cjs` 和 `guard.cjs` 子进程：初始
  需求注入、Stop 续行与循环保护、工具步骤静默、周期恢复、核验、撤销后不再注入该需求、有效条件
  清零后的脚本输出、另一会话隔离、诊断不含需求正文、审计与恢复结果一致。测试从空项目执行仓库安装器和授权命令，直接验证本版技能。

手工验收建议：在临时 DSH home 或可丢弃会话先用 Context Guard 建档，再（可选）将 `periodicCheckSteps` 设为 `3`，用 Context Guard
记录一个明确需求，然后连续进行 3 次不需要用户输入的模型步骤，应看到一条
`[agent-feedback-kit hook output: UserPromptSubmit (periodic check)]` 提醒且第 4 步无提醒；用
`guard.cjs verify`/`revoke` 后下一次周期提醒不应再包含被撤销条件的 id/正文。检查
`diagnostics.jsonl` 的 `hook` 条目是否带 `phase: "periodic"`。

## 停用与卸载

- **临时停用**：在配置中设 `"enabled": false`，下一个生命周期事件起适配器不执行脚本、不注入；
  改回 `true` 恢复。改动会立即在事件上重读，无需重启。若要保留真实用户 hook 但只关闭周期兜底，
  设 `"periodicCheckSteps": 0`。
- **只要自动触发、不要始终运行的开销**：保持默认 `"requireGuardState": true`。它只在本会话建立
  Context Guard 记录后运行；删除该记录后立即静默。若要恢复 0.2.x 的“无记录也提醒”，设
  `"requireGuardState": false`。
- **撤销某脚本授权**：从 `authorizedScripts` 删除对应项并保存；空数组时不运行任何脚本。删除整
  个 `agent-feedback-kit.json` 也回到未配置状态（默认无授权、兜底 15 步但永不运行脚本）。
- **从 DSH 卸载插件**：在插件管理器移除 `dsh-agent-feedback-kit` 本地 bundle（或按所用版本等效
  方式移除该依赖与 `dsh.profile.bundles` 项），再重载/重启 DSH。profile 中的 `link:` 或目录
  junction 只是指向本仓库，不会自动删除适配器源码。
- **清理个人数据（可选）**：删除 `$DSH_HOME/agent-feedback-kit.json` 和
  `$DSH_HOME/agent-feedback-kit/` 诊断目录。除非你确认不再使用 Context Guard，否则不要删除
  `$DSH_HOME/skills/context-guard`、`~/.agents/skills/context-guard` 或其 `work/tasks` 需求记录。
- 卸载适配器不会修改 `billion-context`、Codex 的 `~/.codex/hooks.json` 或任何 Context Guard
  脚本；若此前仅由适配器授权调用，移除授权后这些脚本只在你从其他入口调用时运行。
