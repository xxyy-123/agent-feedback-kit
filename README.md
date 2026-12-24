# Agent Feedback Kit

[![CI](https://github.com/xxyy-123/agent-feedback-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/xxyy-123/agent-feedback-kit/actions/workflows/ci.yml) · **Node.js 20+** · [MIT](LICENSE) · [使用手册](docs/usage.md) · [变更记录](CHANGELOG.md)

**同一个 bug，你愿意给 AI 解释几次？**

上周你提醒它「翻到第二页，别把筛选条件弄丢了」。它修好了。今天换了一个会话，改完排序，同一个 bug 又回来了。

这套工具帮 **Codex、DeepSeek Harness 和 Claude Code** 把一次打回变成项目里的回归检查，把还没验完的工作交给下一个会话。即使换个模型，测试和验收记录也能留下来。

| 你遇到的问题 | 从这里开始 | 会留下什么 |
| --- | --- | --- |
| 同一个错误反复出现 | [错误复盘](skills/failure-review/SKILL.md) | Agent 在项目中补写的测试或静态检查 |
| 换会话后忘了用户要求 | [任务检查点](skills/context-checkpoint/SKILL.md) | 能跨会话读取的任务清单和验证证据 |
| 明明还有漏项就说做完了 | [可选 Codex Hook](hooks.example.toml) | 结束前再检查一次，压缩后读回进度 |
| 不知道返工有没有减少 | [首次验收统计](docs/usage.md#首次验收统计) | 按任务去重的本地人工评价统计 |

## 先跑一次演示

无需模型账号、API Key 或 npm 安装。脚本在临时目录中模拟订单筛选任务，退出时清理数据，不会改动你的项目。

```sh
git clone https://github.com/xxyy-123/agent-feedback-kit.git
cd agent-feedback-kit
node demo.cjs
```

```text
1 / 交付前        还有 1 项待验证，A2 pending
2 / 模拟压缩恢复  下一步：在 375px 宽度下翻页
3 / 补齐模拟证据  未完成 0
4 / 模拟首次验收  1/2 通过，返工后通过不算首过
```

输出节选。演示使用[虚构订单数据](examples/orders.json)，没有真实运行浏览器测试。检查脚本能发现缺失的证据，无法判断证据是否真实。

## 装进你的项目

在工具包根目录，按使用的工具选一行。把 `../my-project` 改为一个已存在的项目目录。

| 工具 | 安装命令 | 使用方式 |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/skills/) | `node install.cjs codex ../my-project` | `$failure-review` 和 `$context-checkpoint` |
| DeepSeek Harness（dsh） | `node install.cjs dsh ../my-project` | 开启文件系统技能发现，从技能列表选择 |
| [Claude Code](https://code.claude.com/docs/en/skills) | `node install.cjs claude ../my-project` | `/failure-review` 和 `/context-checkpoint` |

安装后在目标项目新开会话。Codex 和 dsh 共用 `.agents/skills/`，Claude Code 使用 `.claude/skills/`。安装器只复制两个技能及其配套文件。相同文件可重复安装，遇到内容不同的同名技能会停止。升级前先比较本地改动。

**豆包等聊天客户端**可以粘贴技能正文和脱敏后的任务摘要，请模型列出排查建议。项目没有提供豆包原生插件。没有文件或终端权限的客户端无法直接运行本地检查。


先看哪些文件会写入，再决定是否安装：

```sh
node install.cjs codex ../my-project --dry-run
```

[更新与卸载](docs/usage.md#更新和卸载) · [常见问题](docs/usage.md#常见问题)

## 一次返工能留下什么

### 1. 让这个 bug 下次自己暴露

在 Codex 里输入（Claude Code 把开头的 `$` 换成 `/`）。

> $failure-review 订单列表选了「已付款」，翻到第二页又出现未付款订单。请先复现，再修复。留下一个能捕获原问题的测试，并告诉我它在修复前后分别是什么结果。

[错误复盘 Skill](skills/failure-review/SKILL.md) 会引导 Agent 查清缺陷在哪一层发生。假设问题出在构造请求参数，下面是一次理想交付的示例。

| 你关心的问题 | 这次应该看到的证据 |
| --- | --- |
| 为什么第一页对，第二页错？ | 翻页时重新组装请求，只传了页码，丢了付款状态。 |
| 怎么证明测试抓得到？ | 修复前，第二页请求缺少 `status=paid`，新增断言失败。 |
| 修复有没有引入新问题？ | 修复后原断言通过。清空筛选时再翻页，请求也不会残留旧状态。 |
| 下次谁来发现？ | 将用例纳入项目原有测试套件。以后改排序时，只要运行这组测试，就能检查筛选有没有被带上。 |

这就是**检查左移**。越早能确定对错，越早检查。禁止旧接口可以用 Lint，分页行为可以用单测，只有浏览器里才看得出的错位就用界面验证。已有测试却总被漏跑，再考虑接入 Hook 或 CI。

Skill 给 Agent 提供排查步骤。真正防止问题溜过去的，是它在你的项目里写下并实际运行的检查。

### 2. 换会话后，从还没做完的地方继续

接口测试通过了，手机上还没看。这时要换会话，先说：

> $context-checkpoint 把这次修复保存到 work/tasks/orders/STATE.json。保留「不能改请求协议」这个限制，记下接口验证证据。375px 窄屏还没测，下一步从这里开始。

在新会话里：

> $context-checkpoint 从 work/tasks/orders/STATE.json 恢复。先核对当前代码和上次的证据，再继续未完成项。

[上下文检查点 Skill](skills/context-checkpoint/SKILL.md) 把目标、约束、决策、否决过的方案、剩余风险和验收项保存在一个小文件里。多个工具只要能读到同一份文件，就能接手。代码已经变了，先前的证据就需要重新核验。


## 进一步使用

- [检查点格式与退出码](docs/usage.md#先试一次漏项检查) · [可选的 Codex 恢复配置](docs/usage.md#让-codex-在压缩后接着做)
- [贡献指南](CONTRIBUTING.md) · [反馈问题](https://github.com/xxyy-123/agent-feedback-kit/issues/new/choose) · [数据与安全](SECURITY.md)

## 灵感与许可

本项目受到开发者社区关于检查左移和任务交接的讨论启发，包括项目发起人转述的 X 用户 Patato 的观点。原帖尚未核实，未引用其原文或代码。项目发起人与 AI 助手协作实现。

延伸阅读：[OpenAI Harness Engineering](https://openai.com/index/harness-engineering/) · [Anthropic Context Engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) · [Long-running Agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)

[MIT License](LICENSE)
