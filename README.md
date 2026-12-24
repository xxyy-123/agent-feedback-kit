# Agent Feedback Kit

**第一轮说的“不要改数据库”，上下文压缩后，Codex 还记得吗？**

[![CI](https://github.com/xxyy-123/agent-feedback-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/xxyy-123/agent-feedback-kit/actions/workflows/ci.yml) · Node.js 20+ · [MIT](LICENSE) · [使用手册](CONTEXT-GUARD.md)

**Context Guard** 为同一个 Codex 长任务维护一份可核对的要求清单。它让后续纠正有迹可查，压缩后能读回仍有效的限制，交付前能看到哪些要求还没有验证。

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

演示使用模拟数据，无需模型账号或 API Key。留意三个结果：旧的组件限制被替代，数据库约束仍在，尚无验证证据的要求会被列出。演示检验的是记录和恢复逻辑，真实对话中的语义判断由模型完成。

## 在 Codex 中使用

以下两种方式按需选择，命令都在工具包根目录执行。

### 个人安装，启用恢复提醒

```sh
node guard-setup.cjs
```

在 Codex CLI 输入 `/hooks`，核对四个事件的命令都指向个人技能目录下的 `context-guard/scripts/hook.cjs`，再按需信任。已有个人 `hooks.json` 或同名技能时，安装器会停止以保护原有配置。已经安装过可直接审核。

| 时机 | Hook 做什么 |
| --- | --- |
| 提交新消息 | 提醒核对新增、替换和取消的要求。 |
| 压缩前 | 提示尚未验证的条目。 |
| 恢复或压缩后 | 读回有效要求和下一步。 |
| 准备结束 | 提醒仍缺证据的条目，不强制继续。 |

### 仅安装到一个项目

```sh
node install.cjs codex ../my-project
```

把路径换成已有项目。安装器会将包含 Context Guard 的技能复制到项目的 `.agents/skills/`，不会配置 Hook。打开该项目后可直接说：

> $context-guard 请保存这个任务的原始目标和限制。每次我明确修改要求时，只替换对应条目。完成前按仍有效的要求逐条验证，指出证据和漏项。

## 数据和验证边界

- 个人 Hook 默认按会话定位 `work/tasks/guard-会话编号/intent.json`。请在业务项目中忽略 `work/tasks/`，不要写入密钥或私人信息。换目录或新开对话时，明确提供原记录路径。
- 记录只包含已提取的要求和进度。Hook 不会自动保存整段对话。漏记的要求无法凭空恢复，重要限制可以直接要求 Codex 列出来核对。
- 验收脚本检查证据是否填写，实际结果仍要用测试、代码差异或人工观察确认。相关实现有变动时，先前证据需要重新核验。

## 继续阅读

[Context Guard 使用与停用](CONTEXT-GUARD.md) · [错误复盘 Skill](skills/failure-review/SKILL.md) · [旧版检查点与验收统计](docs/usage.md)

[贡献指南](CONTRIBUTING.md) · [变更记录](CHANGELOG.md) · [反馈问题](https://github.com/xxyy-123/agent-feedback-kit/issues/new/choose) · [数据与安全](SECURITY.md)

## 灵感与许可


本项目受到开发者社区关于检查左移和任务交接的讨论启发，包括项目发起人转述的 X 用户 Patato 的观点。原帖尚未核实，未引用其原文或代码。项目发起人与 AI 助手协作实现。

延伸阅读：[OpenAI Harness Engineering](https://openai.com/index/harness-engineering/) · [Anthropic Context Engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) · [Long-running Agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)

[MIT License](LICENSE)
