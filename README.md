# Agent Feedback Kit

**同一个 bug，你愿意给 AI 解释几次？**

上周你提醒它「翻到第二页，别把筛选条件弄丢了」。它修好了。今天换了一个会话，改完排序，同一个 bug 又回来了。

Agent Feedback Kit 是给 **Codex、DeepSeek Harness 和 Claude Code** 用的两份工作流程和一组本地脚本。它帮你把一次打回变成项目里的回归测试，把还没验完的工作交给下一个会话。即使换个模型，测试和验收记录也能留下来。

[看一次返工](#一次返工能留下什么) · [本地试跑](#先试一次漏项检查) · [装进项目](#装进你的项目) · [压缩后恢复](#让-codex-在压缩后接着做) · [衡量效果](#它真的减少返工了吗)

> **第一次用？** 只装两个 Skill 就能开始。遇到下一个真实缺陷时，试试下面这句话。无需先配置 Hook、搭建服务或改写 AGENTS.md。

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

## 先试一次漏项检查

需要 Git 和 Node.js 20+。本地脚本只用 Node.js 内置模块，无需 npm 安装或模型 API Key。

```sh
git clone https://github.com/xxyy-123/agent-feedback-kit.git
cd agent-feedback-kit
node test.cjs
```

下面这条命令在工具包的 `work/demo` 下创建一份虚构订单任务。重复执行不会覆盖已有文件。

```sh
node skills/context-checkpoint/scripts/state.cjs init work/demo/STATE.json
```

把生成的 JSON 替换成这份演示数据。

```json
{
  "goal": "翻页保留付款状态",
  "constraints": ["不改变请求协议"],
  "decisions": ["复用已有筛选参数"],
  "rejected": ["全量下载后前端筛选，数据量太大"],
  "progress": "接口已验证，窄屏待测",
  "risks": ["窄屏按钮可能被遮挡"],
  "next": "在 375px 宽度下翻页",
  "checks": [
    {"id":"A1","requirement":"第二页仍带付款状态","status":"passed","evidence":"模拟数据：分页请求断言通过"},
    {"id":"A2","requirement":"窄屏可翻页","status":"pending","evidence":""}
  ]
}
```

```sh
node skills/context-checkpoint/scripts/state.cjs check work/demo/STATE.json
node skills/context-checkpoint/scripts/state.cjs finish work/demo/STATE.json
```

**第二条命令按设计会失败。** 你会看到 `未完成 1 A2 pending`。记录格式正确，手机端验收仍然欠一项。此时如果只把 A2 改成 `passed`，脚本还会指出缺少证据。

| 命令 | 退出码 | 含义 |
| --- | --- | --- |
| `check` | 0 | 记录格式有效，可以继续工作 |
| `finish` | 1 | 仍有 pending、failed 或 blocked 项 |
| `finish` | 0 | 所列项目均为 passed，且有非空证据 |
| 任一命令 | 2 | 文件、格式或证据有问题 |

真实任务中，验证完再填结果。无法执行时填 `blocked` 并写明原因。脚本只核对记录，无法识别虚构证据、遗漏的原始需求或过期的测试结果。

## 装进你的项目

在工具包根目录，按使用的工具选一行。把 `../my-project` 改为一个已存在的项目目录。

| 工具 | 安装命令 | 使用方式 |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/skills/) | `node install.cjs codex ../my-project` | `$failure-review` 和 `$context-checkpoint` |
| DeepSeek Harness（dsh） | `node install.cjs dsh ../my-project` | 开启文件系统技能发现，从技能列表选择 |
| [Claude Code](https://code.claude.com/docs/en/skills) | `node install.cjs claude ../my-project` | `/failure-review` 和 `/context-checkpoint` |

安装后在目标项目新开会话。Codex 和 dsh 共用 `.agents/skills/`，Claude Code 使用 `.claude/skills/`。安装器只复制两个技能及其配套文件。相同文件可重复安装，遇到内容不同的同名技能会停止。升级前先比较本地改动。

**豆包等聊天客户端**可以粘贴技能正文和脱敏后的任务摘要，请模型列出排查建议。项目没有提供豆包原生插件。没有文件或终端权限的客户端无法直接运行本地检查。

## 让 Codex 在压缩后接着做

如果你经常手动说「读一下上次的任务记录」，可以给可信的单任务项目启用 [Codex Hooks](https://developers.openai.com/codex/hooks/)。

1. 先用检查点 Skill 保存任务，确认文件里的内容适合发给模型。
2. 打开 [hooks.example.toml](hooks.example.toml)，将命令里的两个路径分别改成工具包 `feedback.cjs` 和该任务 `STATE.json` 的绝对路径。Windows 可用正斜杠。
3. 将需要的段落合并到目标项目 `.codex/config.toml`，保留原有配置。按宿主提示审核并开启新会话。

| 可独立启用的事件 | 实际行为 |
| --- | --- |
| SessionStart | 启动、恢复或压缩后，向模型提供目标、进度、下一步、约束、否决方案和未完成要求。摘要最多截取 2400 个字符。 |
| Stop | 遇到 pending 或 failed 时，请求再检查一次。已因 Stop 继续过的回合不会反复拦截。仅剩 blocked 时提示说明原因。 |

文件不存在时跳过，格式异常时提示。Hook 只读取已保存的状态。重要决策或阶段结束时仍需更新检查点。长摘要可能截断，恢复后要读完整文件。多个并行任务不要共用固定路径，交付后移除对应配置。

## 它真的减少返工了吗？

用**首次验收通过率**看趋势。一次交付后被打回三次，最后终于通过，仍算一次首次未通过。用户后来追加的需求单独记录。

下面是两个虚构任务。在工具包根目录运行：

```sh
echo "pagination regression" | node feedback.cjs record work/demo T1 reject
node feedback.cjs record work/demo T1 pass
node feedback.cjs record work/demo T2 change
node feedback.cjs record work/demo T2 pass
node feedback.cjs stats work/demo
```

```json
{"reviewed":2,"passed":1,"rejected":1,"firstPassPercent":50,"reasons":{"regression":1}}
```

T1 首次被打回，T2 先变更需求再首次通过，因此是 1/2。**50% 是示例数据。** 想衡量自己项目的变化，按阶段分目录记录难度接近的任务，同时看样本量和打回原因。

<details>
<summary>统计口径、隐私和使用边界</summary>

- 收到明确的人工评价后再记录。每个任务使用唯一匿名编号，只计首次 pass 或 reject。change 不参与计算。无样本时比例为 null。
- 拒绝原因通过关键词初筛为遗漏、回归、上下文、验证或样式。未命中或多类命中记为 unknown。分类结果只能帮助定位复盘方向。
- 本地 reviews.jsonl 只保存编号、结果和类别。避免把敏感反馈写入终端历史。请在目标项目确认 Git 已忽略任务文件和评价日志。
- 本地测试覆盖检查脚本、安装目录、冲突保护、模拟 Hook 事件和统计逻辑。实际触发取决于工具版本、配置和模型行为。

</details>

## 灵感与许可

本项目受到开发者社区关于检查左移和任务交接的讨论启发，包括项目发起人转述的 X 用户 Patato 的观点。原帖尚未核实，未引用其原文或代码。项目发起人与 AI 助手协作实现。

延伸阅读：[OpenAI Harness Engineering](https://openai.com/index/harness-engineering/) · [Anthropic Context Engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) · [Long-running Agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)

[MIT License](LICENSE)
