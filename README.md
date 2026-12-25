# Agent Feedback Kit

**第一轮说的“不要改数据库”，上下文压缩后，Codex 还记得吗？**

[![CI](https://github.com/xxyy-123/agent-feedback-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/xxyy-123/agent-feedback-kit/actions/workflows/ci.yml) · Node.js 20+ · [MIT](LICENSE) · [使用手册](CONTEXT-GUARD.md)

**Context Guard** 为同一个长任务维护一份可核对的要求清单。它让后续纠正有迹可查，压缩后能读回仍有效的限制，交付前能看到哪些要求还没有验证。

![订单后台示例：修改组件限制，恢复后发现数据库约束仍待核验](assets/context-guard.gif)

*36 秒无声流程示意，使用虚构任务。画面没有录制真实的模型会话。*

## 只改你明确改过的那一条

你正在做一个订单后台。对话前后出现三句话。

| 你说的话 | 应该怎样处理 |
| --- | --- |
| “不要改数据库，也不要用组件库。” | 分开记录两条限制。 |
| “为什么不用现成的表格组件？” | 回答这个问题。两条限制都保留。 |
| “现在可以用表格组件，其他组件还是自己写。” | 只更新组件限制。“不要改数据库”仍然有效。 |

经历几轮调试和一次上下文压缩后，界面跑通了。但如果还没核对数据库变更，**“不要改数据库”仍是待验收项**。Codex 可以据此继续检查，而你不用重讲整段对话。

## 先跑一次离线演示

```sh
git clone https://github.com/xxyy-123/agent-feedback-kit.git
cd agent-feedback-kit
node demo-guard.cjs
```

无需模型账号或 API Key。脚本预设了两次操作。追问时只读清单，明确纠正后才替换组件限制。最后，`audit` 会列出仍缺证据的 R1（不要改数据库）。脚本没有调用模型、压缩对话或检查真实数据库。

## 在 Codex 中使用

以下两种方式按需选择，命令都在工具包根目录执行。

### 个人安装，启用恢复提醒

```sh
node guard-setup.cjs
```

**安装后还要审核 Hook。** 已安装可直接审核。已有个人 `hooks.json` 或同名技能时，安装器会停止以保护原有配置。

1. **桌面版**打开「设置 → Hooks」。**CLI** 在 Codex 交互终端输入 `/hooks`。如果命令变成了聊天消息，请改用桌面版设置。
2. 核对下表四个事件的命令均指向个人技能目录里的 `context-guard/scripts/hook.cjs`，再选择 Trust（信任）。确认需要的项均已启用且受信任。未信任的 Hook 会被跳过。

| 时机 | Hook 做什么 |
| --- | --- |
| 提交新消息 · `UserPromptSubmit` | 提醒核对新增、替换和取消的要求。 |
| 压缩前 · `PreCompact` | 有未核验项时提示。 |
| 恢复或压缩后 · `SessionStart` | 读回有效要求和下一步。 |
| 准备结束 · `Stop` | 提醒仍缺证据的条目，不强制继续。 |

### 仅安装到一个项目

```sh
node install.cjs codex ../my-project
```

把路径换成已有项目。安装器会将包含 Context Guard 的技能复制到项目的 `.agents/skills/`，不会配置 Hook。打开该项目后可直接说：

> $context-guard 请保存这个任务的原始目标和限制。每次我明确修改要求时，只替换对应条目。完成前按仍有效的要求逐条验证，指出证据和漏项。

## 在 DeepSeek Harness 中使用

在工具包根目录执行以下命令，把路径换成 DSH 实际打开的项目根目录。已有全局技能时可以跳过。

```sh
node install.cjs dsh ../my-project
```

新开会话后试试 `/context-guard 请记住，禁止修改数据库结构，交付时给出验证依据。` 安装器只复制三个技能。

**需要自动提醒时**，按 [DSH 安装指南](adapters/dsh/README.md) 加载本地插件并授权可信脚本。适配器 0.4.1 默认自动启动 Context Guard：尚无记录时会在内存中累计该根会话此前已准入的真实用户提示；之后任一真实用户轮次若在同一轮中又连续进入两次没有新用户输入的模型步骤（通常是两次工具调用后），插件会按轮次保留的原始文本创建初始需求并做一次首次核对。每轮只调用一次工具的逐步澄清也可能在后续轮次达标，纯一问一答本身不建档。已有记录后，每个新用户消息核对一次，默认每 15 个模型步骤兜底一次；需要完全手动建档可设 `"autoStart": false`。DSH 原生压缩成功后，插件会请求恢复摘要。若 `billion-context` 接管压缩且没有发出原生事件，插件会在新消息到来时核对，并默认每 15 个连续模型步骤补查一次。压缩当下可能没有提醒。

自动启动要求 `requireGuardState` 为 `true`（新配置的默认值）。旧版安装若保留了 `"requireGuardState": false`，即使加载 0.4.1 也不会自动建档；重跑安装器会保留这个已有值，请先显式改为 `true`，再新开会话验证。

## 在 Antigravity 中使用

在仓库根目录预览安装。确认后去掉 `--dry-run` 即可安装全局插件，包含三个技能和自动提醒。

```sh
node adapters/antigravity/bin/install.mjs --dry-run
```

每轮首次调用模型时核对要求，随后每 15 次模型调用补查一次。正常结束时发现漏验项，可要求模型再检查一次。Antigravity 没有暴露压缩事件，无法保证在压缩后立即恢复。参见 [项目安装、授权和卸载](adapters/antigravity/README.md)。

## 数据和验证边界

**真实对话中，模型判断一句话是追问还是变更。** 脚本按给定操作更新记录。`node test-guard.cjs --long` 在独立进程中更新和重载 100 次，只验证本地记录能否保留。真实长对话的遗漏率、返工次数和额外开销需要[对照评测](eval/README.md)。自动启动、周期核对和压缩恢复说明的是检查会被触发，不等于已证明能降低遗漏率、打回率或返工成本。

- 个人 Hook 默认按会话定位 `work/tasks/guard-会话编号/intent.json`。请在业务项目中忽略 `work/tasks/`，不要写入密钥或私人信息。换目录或新开对话时，明确提供原记录路径。
- 记录只包含已提取的要求和进度。Hook 不会自动保存整段对话。DSH 适配器 0.4.1 的自动启动例外：它会保留该根会话启动前已准入的原始用户提示文本（同一批次多条、跨多轮澄清均保留），在满足自动启动条件时写入为该会话记录的 `initial-request`（除非 `autoStart` 关闭）；非文本附件只留可见占位符，不保存原图或二进制。该提示的后续对话仍由模型按 Context Guard 流程提取。请勿在提示或项目中放入不希望落盘的密钥或敏感信息；关闭 `autoStart` 或在不含敏感问答的新会话中使用。漏记的要求无法凭空恢复，重要限制可以直接要求模型列出来核对。
- 验收脚本检查证据是否填写，实际结果仍要用测试、代码差异或人工观察确认。相关实现有变动时，先前证据需要重新核验。

## 继续阅读

[Context Guard 使用与停用](CONTEXT-GUARD.md) · [错误复盘 Skill](skills/failure-review/SKILL.md) · [旧版检查点与验收统计](docs/usage.md)

[贡献指南](CONTRIBUTING.md) · [变更记录](CHANGELOG.md) · [反馈问题](https://github.com/xxyy-123/agent-feedback-kit/issues/new/choose) · [数据与安全](SECURITY.md)

## 灵感与许可


本项目受到开发者社区关于检查左移和任务交接的讨论启发，包括项目发起人转述的 X 用户 Patato 的观点。原帖尚未核实，未引用其原文或代码。项目发起人与 AI 助手协作实现。

延伸阅读：[OpenAI Harness Engineering](https://openai.com/index/harness-engineering/) · [Anthropic Context Engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) · [Long-running Agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)

[MIT License](LICENSE)
