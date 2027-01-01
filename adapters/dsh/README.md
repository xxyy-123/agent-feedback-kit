# Agent Feedback Kit · DSH 宿主适配器

这是 **Agent Feedback Kit 的独立 DeepSeek Harness（DSH）宿主适配器**，包名为
`dsh-agent-feedback-kit`。它把已经安装的 Context Guard hook 接到 DSH 的模型生命周期上；
需求存储、新增、替换、撤销、核验、恢复和审计仍由 Context Guard 自己完成，本适配器不维护
第二份任务状态。

适配器 **0.4.2** 优先读取当前会话的 `guard-<session_id>/intent.json`。没有会话记录时，
根会话会在首次模型调用前查找 `work/tasks/<name>/task.json`。唯一未结项任务会通过
已授权的 Context Guard 脚本恢复。多个候选只提示任务名，等待明确目标，不会新建重复记录。

没有上述记录时，适配器在内存中累计已准入的真实用户提示。之后任一真实用户轮次若在同一 turn 中
又连续进入两次没有新用户输入的模型步骤（通常是两次工具调用之后），就用按轮次保留的原始
提示创建该会话的标准 `work/tasks/guard-<session_id>/intent.json`，并由真实
`UserPromptSubmit` Hook 做一次首次核对。每轮只调用一次工具的逐步澄清可跨轮累计，纯文本
一问一答本身不建档。已有记录后的每轮核对、可选周期兜底、压缩恢复和 Stop 防循环仍然生效。

## 组件与边界

`runtime.mjs` 提供脚本配置解析、子进程执行、超时及有界输出解码。DSH 包直接携带这个模块，Antigravity 安装器在组装时复用其源码。两个插件独立配置和授权，不共享任务状态。

已领取的消息在一次遍历中过滤过期提醒。无待恢复内容且未到核对周期的步骤跳过额外的配置重读；脚本执行或压缩恢复涉及异步等待时仍会复查记录版本。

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
  "autoStart": true,
  "authorizedScripts": [
    "skills/context-guard/scripts/hook.cjs"
  ],
  "periodicCheckSteps": 0
}
```

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | `false` 时所有生命周期处理器直接跳过；配置在事件上重读。 |
| `requireGuardState` | `true` | 检测当前会话记录和命名交接任务。多个交接任务只触发启动时的选择提示。`false` 恢复 0.2.x 的始终运行行为。非布尔值记配置问题并回退到 `true`。 |
| `autoStart` | `true` | 自动启动兜底。`requireGuardState: true`、至少一个授权脚本实际存在且当前根会话没有可用记录或交接候选时，在当前会话内存中累计已准入的真实用户提示；之后任一真实用户轮次的同一 turn 若连续进入两次没有新用户输入的模型步骤（通常是两次工具调用之后），用**按轮次保留的原始提示文本**建立首批标准 Context Guard 记录，随后仅运行一次真实 `UserPromptSubmit` 核对。每轮一个工具续步的澄清可累计，纯一问一答本身不建档；别的 turn 或后台步骤不能消费旧候选。设为 `false` 恢复 0.3.x 的“必须已有记录，或由模型/用户手动建档”模式，并关闭这些提示的自动内存累计。非布尔值记配置问题并回退到 `true`。 |
| `authorizedScripts` | `[]` | 显式授权的 JS 脚本路径数组。`~` 展开到用户目录；相对路径相对配置文件所在目录解析；Windows 比较不区分大小写并去重。 |
| `periodicCheckSteps` | `0` | 可选的周期兜底间隔，以模型步骤计。`0` 关闭兜底。必须是整数，否则忽略并记配置问题。 |
| `defaultTimeoutSec` | `10` | 每次脚本运行的墙钟超时秒数，超时会终止子进程树；必须为有限正数。 |
| `maxOutputBytes` | `262144`（256 KiB） | stdout 上限；超出即视为该脚本本次失败并丢弃其输出。stderr 最多收 64 KiB，仅诊断不注入。 |
| `diagnostics` | `true` | 是否追加 JSONL 诊断。 |

`setup` 会写入 `0600` 权限，并在已有配置上保留未知字段和其他设置。也可手工编辑，但请只授权
你信任的脚本：它继承 DSH 进程的系统权限、环境变量，并能看到 DSH 传入的会话 id、工作目录和
真实用户提示内容。

### 自动启动与按需启用

DSH 的会话通常会长期复用，而旧的 DSH 适配器会在每个真实用户输入、每个会话结束以及每 15 个
模型步骤上执行授权脚本。即使只是“改个错别字”或与 Context Guard 无关的短对话，实际安装了
`hook.cjs` 也会返回静态使用说明，于是上下文里会多出一条用户角色的 Hook 提醒。

- 每个接管范围明确的根会话先看自己的真实记录。已有记录时走 0.3.x 的按需路径：每个真实用户输入
  核对一次，每 `periodicCheckSteps` 个模型步骤兜底一次，原生压缩恢复，Stop 最多续行一次。
  适配器用文件元数据判定记录代际，不会读取其他会话的私有 `intent.json`。
- 没有私有记录时，宿主检查命名交接文件的版本、状态及归档一致性。损坏或缺失的关闭回执
  交给已授权的 Hook 复核。目录链接、文件链接及 `guard-*` 子目录不参与命名任务发现。
  选定任务后，宿主向 Hook 传入绝对路径 `handoff_file`，脚本会独立核对路径及记录有效性。
  同一 agent 在后续用户轮次、压缩、周期核验和 Stop 沿用该路径。如果文件被删除或正常关闭，
  本 agent 静默，不会改接其他任务。新建会话可重新发现。只有实际出现本会话私有记录时，
  才优先使用该记录。跨会话共享只适用于显式命名的交接任务。
- 默认 `autoStart: true` 仅在没有记录、`enabled`、`requireGuardState`、至少一个授权脚本路径
  实际指向文件且事件来自根会话（不是 `subagent`/子代理）时启用。所有已准入的真实
  用户提示会在当前会话的适配器内存中按接收顺序累计，**不摘录、不摘要、不改写到其他文件**；
  到达新 turn 不清除这些候选。同一批次或多轮的多条提示若处于同一 turn，以
  `User message 1:`、`User message 2:` 标签合并，跨 turn 则用 `User turn N:` 分组，
  不会由最后一条覆盖前面的
  要求。`role: "user"` 且 `source.kind === "user"` 的消息被视为用户输入。Web 公共控制器会附上
  非空 `source.rpcId`（显式空字符串会被拒绝）；真实 DSH 0.3.0-rc.5 的 headless CLI 路径不会附
  这个字段，因此“没有 rpcId”本身不能作为合成消息的判据，否则 CLI 永远无法自动启动。DSH 自己
  的运行上下文、技能目录和 timeline priority 使用其他 `source.kind`，会被排除；timeline 插件
  直接合成的 user-role 继续/移除通知（`Continue task tree ...`、`User removed task tree ...`）
  使用 `kind: "user"` 且无 rpcId，适配器按这两个已核实的固定模板前缀排除。该 CLI 兼容判断是
  基于已安装插件源码的窄规则，不是通用来源认证：真实用户若在无 rpcId 的 CLI 里恰好以这两个
  模板前缀开始提示，会被误当作合成消息（Web 路径有 rpcId，不受此回退影响）；DSH 或 timeline
  将来改动模板时也可能失效，更新宿主后应重新运行 `on-demand.test.mjs` 的真实模板用例。
- 发给适配器的真实用户提示重置当前 turn 的续步计数，但保留候选。同一 `turn` 随后连续经过
  两次没有新用户输入的 `agent/pre-step` 进入决策（通常是两次工具调用后的模型续步）后，
  适配器才在项目目录创建该会话的标准 Context Guard 记录：版本、到此刻各轮累计的原始
  提示文本作为一条 active 初始需求、`initial-request` 来源和历史都按 Context Guard 的结构
  写入。此前每轮只有一次工具调用的澄清不会在当轮单独建档，但可在后续真正达到两次续步的
  轮次参与启动；纯一问一答本身不建档。这里不会猜测用户意图或提取子条件；原始文本由后续
  Context Guard 自理。写入沿用 `guard.cjs` 的 `intent.json.lock` 协议：拿不到锁时记 `busy`
  并放行，不改写或清理他人的锁；在锁内检测到已有记录则记 `existing`，绝不覆盖已有要求。
- 自动建档成功后，本次续步立即调用真实 `UserPromptSubmit` Hook 做一次首次核对（传给它的仍是
  候选的真实用户提示，附 `phase: "auto-start"`），并清零周期计数；不会在同一步再插入周期兜底。
  核对输出照常带来源标记并只投递一次，并在末尾附上说明：这里保存的是原始摘录而非已拆分的
  要求表，应先 `restore`，用 `replace`/`revoke` 整理 `initial-request`，把长期有效约束逐条
  建立并更新进度，不要把整段历史永久作为一条要求。只有本次确实由适配器创建记录时才附这段
  说明。`guard/auto-start` 诊断只记录 `created`/`existing`/`error` 等状态，不含提示正文。
  未经额外人工提醒，模型是否调用 `context-guard`、何时 verify/revoke 仍由真实模型行为决定。
- **一问一答本身不建档，但候选不会因此被遗忘**：若一个 turn 没有达到两次无用户续步，
  `turn-stopping` 或新 turn 只重置续步计数，已准入的提示仍在当前会话内存中，供后续真正
  达到门槛的轮次一并建档。其他插件唤醒、后台 agent 或另一个 turn 的续步不能消费旧候选；
  新的真实用户提示会重置当前轮计数。只要有记录出现（包括其他进程/模型并发创建），下一次
  `agent/pre-step` 就清除候选且不重复运行首次核对。自动创建失败或锁忙碌只记录一次
  warning，本次 Hook 不运行，不重试或循环；之后的新真实用户提示可再试。因为未建档的短问答
  可能随同后续长任务落盘，敏感内容应在新建/清理后的会话处理，或设 `autoStart: false`。
- Context Guard 的记录字段只能保存文本。自动启动保存文本块原文，对图片或其他非文本块写入
  可见占位符（如 `[attachment: image]`），不复制二进制内容。这不等于保存了原附件；后续判断
  仍需读取原对话中的附件，不应把占位符当作已经核验了图片要求。
- 没有记录且候选未满足继续条件时，`SessionStart`、`UserPromptSubmit`、周期兜底、
  `PreCompact`/压缩恢复和 `Stop` 都不启动授权脚本，也不注入 Hook 消息。模型仍可正常加载
  `context-guard` Skill 并手动建档。若要不允许自动建档、只在模型或用户已建档后启用，设
  `"autoStart": false`；设为 `false` 仍保留“已有记录后运行”的按需边界，而不是 0.2.x 的始终运行。
- 子会话即使与父会话共享 `session_id` 也不会因父会话记录而启用：`header.origin === "subagent"`
  直接静默；这与 `hook.cjs` 对带 `agent_id` 事件的拒绝规则一致，同时省去无用的子进程。
- 删除/归档本会话记录后，下一个生命周期事件起立即静默；之后由模型手动重建记录是一个新代际，
  不会复活旧要求。当前 turn 中不会因为同一个旧提示再次自动建档；**之后的新真实用户提示**可以
  在完成的另一个多步骤 turn 中重新触发自动启动，这是默认兜底，不是恢复旧记录。若希望删除后
  永远不由适配器自动重建，设 `"autoStart": false`；要彻底暂停 Hook 仍可设置 `enabled: false`。
- 每次由适配器投递的 Hook 消息都携带产生它时的记录代际（`source.recordRevision`）。删除并重建、
  或记录被改写使代际变化时，适配器会从 live inbox 撤回尚未 claim 的旧消息，并在下一
  `agent/pre-step` 过滤 DSH 已 claim 的旧消息；已经启动但尚未返回的 SessionStart、Stop、
  压缩前/后 Hook 也会在 await 返回后重新核对代际。代际只覆盖本适配器的消息，不能撤回模型
  已经在该次调用里读过的历史。被撤回的旧 Stop 不计入新代际本轮的续行配额；压缩恢复则在第一个
  await 前一次性 claim 全部待投递项，避免 timer 与 pre-step 重复投递同一份恢复文本。脚本失败、
  无输出和 `requireGuardState: false` 的旧行为不变。
  DSH 在 pre-step 结果没有任何消息时会直接结束本轮，因此“释放续行配额”只保证之后再次进入 Stop
  时不被旧代际占用，不保证同一 turn 会主动重新运行 Stop；下一轮或下一条真实用户消息会恢复核对。
- `autoStart` 和 `requireGuardState` 都是 **DSH 适配器本地配置**，不写入共享 `SKILL.md`，不改变 `guard.cjs`/`hook.cjs`，
  也不改变 Codex 或 Antigravity 的适配器。

## DSH 生命周期映射

| DSH 事件 | 传给授权脚本的 `hook_event_name` | 行为 |
| --- | --- | --- |
| `agent/created` | `SessionStart` | 仅在当前会话已启用 Guard 时运行；`source` 取 DSH 创建来源（如 `startup`）；输出随下一个模型调用进入上下文，不唤醒 agent。 |
| `agent/pre-step` 的 `enter` 决策且包含真实用户消息 | `UserPromptSubmit` | `role: "user"`、`source.kind === "user"`；有 `rpcId` 时必须为非空字符串，无 `rpcId` 的 headless CLI 真实提示也接受，但排除上述两个 timeline 固定模板。`prompt` 为文本块拼接（非文本块为可见占位符）。运行上下文、工具结果、技能目录及其他 `source.kind` 不触发。 |
| 自动启动的原始用户提示之后同 turn 连续两个无用户续步 | 先写标准记录，再调用 `UserPromptSubmit`（`phase: "auto-start"`） | 根会话、无记录且有实际存在的授权脚本时生效；一个工具续步不触发；自动产出的核对消息不计作用户需求，不唤醒另一轮。创建失败或锁忙碌只放行，不伪造输出。 |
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
- 设置正整数并达到 `periodicCheckSteps` 时（默认关闭），在本次进入决策里用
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
- 自动建档在 `agent/pre-step` 内完成：目录/文件写失败、记录已并发出现、读取失败等只记一次
  `guard/auto-start` 诊断并放行本次续步，不重试、不重复调用 Hook。若记录已由模型/其他进程在
  两步之间建好，则当作已有的 `existing` 记录，仍在本 turn 只做一次初始核对。
- 每个授权脚本独立运行并结算错误；多个脚本的输出去重后合并。返回的 AbortSignal 已中止时会跳过
  启动脚本；中止不会把已拒绝的 pre-step 决策变成接受。
- `Stop` 双重防循环：首次以当前 `turn` 为键允许一次续行；同一 turn 再次询问时向脚本传
  `stop_hook_active: true`，且即使第三方脚本忽略该字段，适配器也不会再次 steer。新的真实用户
  消息会清除当前 turn 的 Stop 限制；尚未投递就被删除/替换记录撤回的旧 Stop 也会释放该配额。
- 私有状态按 agent 会话分别保存。Context Guard 根据 `session_id` 定位本会话的
  `work/tasks/guard-<session_id>/intent.json`，显式命名的交接文件允许跨会话读取。脚本是独立子进程，
  记录文件损坏也不会导致插件崩溃。`agent/disposed` 与 `dispose` 会清理内存状态和定时器。
- 诊断：`$DSH_HOME/agent-feedback-kit/diagnostics.jsonl`。`plugin/loaded` 记录版本、授权脚本数量、
  周期步数、`requireGuardState` 与 `autoStart`；`hook` 记录事件、状态、运行数量、文本条数、耗时、是否截断、`stop_hook_active` 或
  `phase`/`everyModelSteps`/`modelSteps` 等元数据；`guard/auto-start` 记录自动建档状态。诊断不记录提示词正文或 hook 输出正文。

## 验证

在完整仓库的 `adapters/dsh/` 目录运行测试。测试模拟 DSH 宿主事件并调用实际插件和脚本：

```sh
npm test
# 等价于：
node --test test/bridge.test.mjs test/plugin.test.mjs test/periodic.test.mjs test/on-demand.test.mjs test/setup.test.mjs test/context-guard.integration.test.mjs
```

覆盖内容：

- `bridge.test.mjs`：只看 DSH 自有配置、默认不授权、去重、路径解析、脚本 stdin/环境/cwd 精确输入、
  输出解析、非零/非法输出/超大输出/超时/缺失脚本放行、Stop 两阶段与防重复、禁用状态。
- `plugin.test.mjs`：真实 `apply(ctx)` 生命周期；启动、真实用户核对、工具步骤不重复、原生自动/手动
  压缩 PreCompact+恢复、失败压缩静默、Stop 循环边界、prompt 重置、诊断不含正文、禁用与 dispose。
- `on-demand.test.mjs`：默认按需启用；无记录时不启动 Hook/注入/续行，建档后正常核对与兜底，
  自动建档只发生在真实提示更新后的第二个同 turn 无用户续步且默认只做一次初始核对，纯短问答
  不单独建档；跨多轮逐步澄清的原始文本完整保留，别的 turn 或后台步骤不能推进计数或消费旧候选，
  多消息批次全部保留、无 `rpcId` 的 headless CLI 真实提示可用、两个 timeline user-role 模板不启动或覆盖、无有效授权脚本不落盘、锁忙碌不覆盖、
  非文本块有可见占位符，
  子会话不能用父会话记录启用；记录删除后立即静默；记录删除/重建时
  撤回或过滤旧 inbox 消息，慢 UserPromptSubmit/SessionStart/Stop/压缩恢复不得跨越代际投递；
  撤回旧 Stop 释放新代际的续行配额，并发待投递的压缩恢复不会被重复 claim。
- `handoff.test.mjs` 覆盖首次恢复、跨阶段复用、私有状态优先、候选歧义、异常关闭与链接隔离。
- `periodic.test.mjs` 覆盖默认关闭、显式间隔、连续两个间隔、可配置 3 步、真实用户消息与
  压缩恢复抢占并重置、Stop 联合、`0` 完全关闭。
- `setup.test.mjs`：自动发现 DSH skill、相对路径、保留设置、去重授权、迁移 `hooksFile`、坏配置不
  覆盖、CLI 帮助/退出码。
- `context-guard.integration.test.mjs`：通过适配器驱动真实 `hook.cjs` 和 `guard.cjs` 子进程：初始
  需求注入、默认自动建档后原始文本经真实 `restore` 精确保留、初始核对及自动建档说明、Stop 续行与循环保护、工具步骤静默、周期恢复、核验、撤销后不再注入该需求、有效条件
  清零后的脚本输出、另一会话隔离、诊断不含需求正文、审计与恢复结果一致。测试从空项目执行仓库安装器和授权命令，直接验证本版技能。

手工验收建议：在临时 DSH home 或可丢弃会话给适配器授权真实 `hook.cjs`，保持默认 `autoStart: true`，
然后提出一个会连续触发至少两次工具调用的真实多步骤任务；第二个无用户续步应自动出现记录和一次
`UserPromptSubmit (auto-start)` 核对并带原始摘录整理说明（纯一问一答及只调用一次工具的短查询不应出现）。
也可先发两轮各只调用一次工具的澄清，再在下一轮触发两次工具续步；此时记录应按 `User turn N:` 保留此前两轮原文。
也可先用 Context Guard 手动建档，
再（可选）将 `periodicCheckSteps` 设为 `3`，用 Context Guard
记录一个明确需求，然后连续进行 3 次不需要用户输入的模型步骤，应看到一条
`[agent-feedback-kit hook output: UserPromptSubmit (periodic check)]` 提醒且第 4 步无提醒；用
`guard.cjs verify`/`revoke` 后下一次周期提醒不应再包含被撤销条件的 id/正文。检查
`diagnostics.jsonl` 的 `hook` 条目是否带 `phase: "periodic"`。

## 停用与卸载

- **临时停用**：在配置中设 `"enabled": false`，下一个生命周期事件起适配器不执行脚本、不注入；
  改回 `true` 恢复。改动会立即在事件上重读，无需重启。若要保留真实用户 hook 但只关闭周期兜底，
  设 `"periodicCheckSteps": 0`。
- **只要自动触发、不要始终运行的开销**：保持默认 `"requireGuardState": true`。会话中有私有记录或
  命名交接任务时按需运行。默认的多步骤根任务在没有候选时会自动建档。希望完全不自动建档时设
  `"autoStart": false`；删除记录后立即静默，之后的新多步骤任务在默认情况下仍可重新启动，关闭
  `autoStart` 则需手动建档。若要恢复 0.2.x 的“无记录也提醒”，设 `"requireGuardState": false`。
- **撤销某脚本授权**：从 `authorizedScripts` 删除对应项并保存；空数组时不运行任何脚本。删除整
  个 `agent-feedback-kit.json` 也回到未配置状态（默认无授权，周期兜底关闭）。
- **从 DSH 卸载插件**：在插件管理器移除 `dsh-agent-feedback-kit` 本地 bundle（或按所用版本等效
  方式移除该依赖与 `dsh.profile.bundles` 项），再重载/重启 DSH。profile 中的 `link:` 或目录
  junction 只是指向本仓库，不会自动删除适配器源码。
- **清理个人数据（可选）**：删除 `$DSH_HOME/agent-feedback-kit.json` 和
  `$DSH_HOME/agent-feedback-kit/` 诊断目录。除非你确认不再使用 Context Guard，否则不要删除
  `$DSH_HOME/skills/context-guard`、`~/.agents/skills/context-guard` 或其 `work/tasks` 需求记录。
- 卸载适配器不会修改 `billion-context`、Codex 的 `~/.codex/hooks.json` 或任何 Context Guard
  脚本；若此前仅由适配器授权调用，移除授权后这些脚本只在你从其他入口调用时运行。
