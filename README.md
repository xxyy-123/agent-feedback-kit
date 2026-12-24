# Agent Feedback Kit

让代码检查接住重复犯的错，让下一次会话知道还有什么没做。

Two portable skills for regression prevention and verifiable task handoffs. Node.js 20+, no package install or API key required for the local tools.

| 技能 | 什么时候用 | 交付结果 |
| --- | --- | --- |
| [failure-review](skills/failure-review/SKILL.md) | 已交付的功能被打回 | 复现缺陷，选择类型约束、Lint 或回归测试，验证修复 |
| [context-checkpoint](skills/context-checkpoint/SKILL.md) | 长任务中断、压缩或移交 | 记录约束、已否决方案、未完成项及验证证据 |

## 快速开始

在工具包根目录运行。把最后一个参数改成已存在的目标项目路径。安装只写入该项目，不修改全局配置。遇到同名且内容不同的技能时停止。

```sh
git clone https://github.com/xxyy-123/agent-feedback-kit.git
cd agent-feedback-kit
node test.cjs
node install.cjs codex ../my-project
```

| 使用环境 | 安装命令 | 目标目录 |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/skills/) | `node install.cjs codex ../my-project` | `.agents/skills/` |
| DeepSeek Harness (dsh) | `node install.cjs dsh ../my-project` | 与 Codex 共用，需启用文件系统技能发现 |
| [Claude Code](https://code.claude.com/docs/en/skills) | `node install.cjs claude ../my-project` | `.claude/skills/` |

在目标项目中打开新会话。Codex 可用 `$failure-review`，Claude Code 可用 `/failure-review`，dsh 可从技能列表选择。安装测试覆盖文件布局，实际触发取决于宿主版本和配置。

**豆包等聊天客户端**可以手动粘贴技能正文和脱敏后的任务信息，请模型给出检查建议。没有本地文件和命令权限时，需要在本地另行执行验证。此项目未提供豆包原生插件，也不会自行上传任务。

## 示例：翻页后筛选条件丢失

> 使用 failure-review 修复翻页后丢失筛选条件的问题。先用两个类别的数据复现，确认第二页只显示选中的类别，再验证清空筛选后能显示全部类别。

若已有检查但经常漏跑，优先在已有 Hook 或 CI 中复用检查命令。不要把每次缺陷都写入 AGENTS.md。

> 使用 context-checkpoint 保存任务。接口测试已经通过，移动端还没测。下一次打开时先核对当前代码和证据，再继续移动端验证。

在本仓库试用检查脚本，或在目标项目把下方脚本路径换成实际安装位置。

```sh
node skills/context-checkpoint/scripts/state.cjs init work/tasks/demo/STATE.json
# 编辑生成的 JSON，填写目标、进度、下一步、验收要求和证据
node skills/context-checkpoint/scripts/state.cjs check work/tasks/demo/STATE.json
node skills/context-checkpoint/scripts/state.cjs finish work/tasks/demo/STATE.json
```

每项检查保留唯一 id。待处理用 `pending`，失败用 `failed`，受阻用 `blocked`，通过用 `passed`。除待处理外均须填写 evidence。示例记录如下。

```json
{
  "goal": "翻页保留筛选条件",
  "constraints": ["不改变请求协议"],
  "decisions": ["复用现有筛选参数"],
  "rejected": [],
  "progress": "接口测试完成",
  "risks": ["移动端未验证"],
  "next": "验证窄屏翻页",
  "checks": [
    {"id":"A1","requirement":"第二页只返回所选类别","status":"passed","evidence":"示例：分页接口用例通过"},
    {"id":"A2","requirement":"窄屏翻页后筛选仍有效","status":"pending","evidence":""}
  ]
}
```

此示例 check 返回 0，finish 返回 1。格式错误、证据缺失或文件读写失败返回 2。脚本不执行记录中的命令，无法判断证据真假、需求是否遗漏或代码是否已变更。它不会自动拦截会话结束、调整压缩阈值或注册 Hook。

**隐私**：在目标项目自行确认状态文件已被 Git 忽略。不要保存密钥、原始会话或客户数据。

## 灵感与许可

本项目受开发者社区有关检查左移和任务交接的讨论启发，包括项目发起人转述的 X 用户 Patato 的观点。原帖尚未核实，未引用其原文或代码。实现由项目发起人与 AI 助手协作完成。

延伸阅读：[OpenAI Harness Engineering](https://openai.com/index/harness-engineering/) · [Anthropic Context Engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) · [Long-running Agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)

[MIT License](LICENSE)

## 可选的 Codex Hook 和人工验收统计

先运行 `node test.cjs`。仅在可信、单任务项目中使用 [配置示例](hooks.example.toml)。把两处命令中的工具包和状态文件改为实际绝对路径，Windows 可使用正斜杠。把所需段落合并到项目 `.codex/config.toml`，按宿主提示审核，重新开启会话。安装脚本不会自动启用 Hook。参见 [Codex Hooks](https://developers.openai.com/codex/hooks/)。

- SessionStart 在启动、恢复或压缩后提供已保存的任务摘要，最长 2400 个字符。状态中的目标、进度、下一步、约束、否决方案和未完成要求会进入模型上下文，请先脱敏。不会自动从对话提取或保存新状态。
- Stop 遇到 pending 或 failed 时请求继续一次。已触发过的回合不再阻塞。只有 blocked 时提示，不强行重试。文件缺失时跳过，格式异常时提示。多会话共用同一目录时不要启用固定任务配置。交付后移除相应段落。
- 也可只启用 SessionStart。正式交付仍需核对真实证据并执行 finish。

收到明确的人工评价后记录一次。示例在工具包根目录执行，使用独立的演示目录。

```sh
echo "翻页功能回归" | node feedback.cjs record work/demo T1 reject
node feedback.cjs record work/demo T1 pass
node feedback.cjs record work/demo T2 change
node feedback.cjs record work/demo T2 pass
node feedback.cjs stats work/demo
```

预期 2 个已评价任务，1 个首次通过，首次通过率 50%。每个任务编号只计第一次 pass 或 reject。change 表示需求变化，不计入评价。没有样本时比例为 null。每个新任务使用唯一的匿名编号，不能用自动测试结果代替人工验收。

拒绝原因按关键词粗分为 omission（遗漏）、regression（回归）、context（上下文）、verification（验证）、style（样式）。无匹配或多类命中记 unknown，仍需人工复核根因。reviews.jsonl 仅追加编号、结果和分类，不存反馈原文。避免把敏感信息写进命令历史或同步日志。可用标准输入传入文本。
