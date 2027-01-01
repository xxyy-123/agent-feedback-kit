# 使用手册

[项目首页](../README.md) · [演示数据](../examples/orders.json) · [安全说明](../SECURITY.md)

[防复发检查的完整流程](failure-review.md) · [Antigravity 项目与全局插件](../adapters/antigravity/README.md)

## 更新和卸载

先用 node install.cjs codex ../my-project --dry-run 预览。替换 codex 可检查 dsh 或 claude。旧版文件有差异时会退出并列出冲突路径。先备份并比较自己改过的内容，再将旧技能目录移出扫描路径，运行安装器，按需合并自定义内容。

卸载时先移除自己添加的 Hook 配置段，然后只移走工具包安装的技能目录。DSH 用户先按 [停用与卸载](../adapters/dsh/README.md) 解除脚本授权。Codex 与 dsh 共用一份目录，移走会同时影响两者。任务记录和评价日志独立保存。

## 常见问题

- 看不到技能时，请确认打开的是安装时选中的目标项目，检查技能目录、宿主版本和技能发现设置，再新开会话。
- 恢复内容不全时，检查配置中的任务路径和更新时间。摘要分字段限制长度，省略号表示需要回到完整记录复核。
- 运行测试时请使用 Node.js 20 或更新版本。无需运行 npm install。
## 先试一次漏项检查

需要 Git 和 Node.js 20+。本地脚本只用 Node.js 内置模块，无需 npm 安装或模型 API Key。

```sh
git clone https://github.com/xxyy-123/agent-feedback-kit.git
cd agent-feedback-kit
node test.cjs
```

以下命令都在仓库根目录运行。下面这条命令在工具包的 `work/demo` 下创建一份虚构订单任务。重复执行不会覆盖已有文件。

```sh
node skills/context-guard/scripts/guard.cjs save work/demo/task.json '{"goal":"翻页保留付款状态","rules":[{"id":"A1","text":"第二页仍带付款状态"},{"id":"A2","text":"窄屏可翻页"}],"rejected":[{"option":"全量下载后前端筛选","reason":"数据量太大"}],"next":"在 375px 宽度下翻页"}'
node skills/context-guard/scripts/guard.cjs audit work/demo/task.json
```

**第二条命令按设计会失败（退出码 1）。** 两项要求尚未验收。以下为业务项目中的示意命令，测试文件需由项目提供。先核对实际断言和覆盖范围，再按要求逐项验证。

```sh
node skills/context-guard/scripts/guard.cjs verify work/demo/task.json A1 --cmd "node --test test/payment-filter.test.js"
node skills/context-guard/scripts/guard.cjs verify work/demo/task.json A2 --cmd "node --test test/narrow-pagination.test.js"
node skills/context-guard/scripts/guard.cjs close work/demo/task.json "演示完成"
```

若一个测试套件确实覆盖多条要求，在建档时给对应规则设置相同的 `checkGroup`，才可用一次命令批量验证。`close --cmd` 也受此限制。用 `restore` 查看结项结果，`manual` 包含文字证据，`forced` 表示强制归档，两者都不能当作 `verified`。

跨会话交接建议保存在 `work/tasks/<任务名>/task.json`；新开会话的 `SessionStart` 会自动发现项目内唯一一个 `status: "open"` 的交接任务（存在多个时仅提示确认，不合并）。

| 命令 | 退出码 | 含义 |
| --- | --- | --- |
| `save` | 0 | 批量建档或更新成功（超过 8 条红线给出预警） |
| `audit` / `close` | 1 | 仍有未验收红线，拒绝通过或结项 |
| `verify --cmd` | 2 | 验证命令非零退出，拒绝写入通过证据 |
| `close` | 0 | 完成归档，回执写入 `archive/`，后续对话 0 注入 |

真实任务中，验证完再填结果；脚本拒绝“已检查 / 已完成 / 将在回复中说明”等空壳证据。

## 装进你的项目

Antigravity 采用[单独的插件安装器](../adapters/antigravity/README.md)，可按项目或全局安装。

在工具包根目录，按使用的工具选一行。把 `../my-project` 改为一个已存在的项目目录。

| 工具 | 安装命令 | 使用方式 |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/skills/) | `node install.cjs codex ../my-project` | `$context-guard` 和 `$failure-review` |
| DeepSeek Harness（dsh） | `node install.cjs dsh ../my-project` | 使用 `/context-guard`，自动提醒需[另装插件](../adapters/dsh/README.md) |
| [Claude Code](https://code.claude.com/docs/en/skills) | `node install.cjs claude ../my-project` | `/context-guard` 和 `/failure-review` |

安装后在目标项目新开会话。Codex 和 dsh 共用 `.agents/skills/`，Claude Code 使用 `.claude/skills/`，三者均安装统一的 2 个技能（`context-guard` 与 `failure-review`）。安装器不启用 Hook。相同文件可重复安装，遇到内容不同的同名技能会停止。升级前先比较本地改动。

**豆包等聊天客户端**可以粘贴技能正文和脱敏后的任务摘要，请模型列出排查建议。项目没有提供豆包原生插件。没有文件或终端权限的客户端无法直接运行本地检查。

## 让 Codex 在压缩后接着做

如果你经常手动说「读一下上次的任务记录」，可以给可信的单任务项目启用 [Codex Hooks](https://developers.openai.com/codex/hooks/)。

1. 先用检查点 Skill 保存任务，确认文件里的内容适合发给模型。
2. 打开 [hooks.example.toml](../hooks.example.toml)，将命令里的两个路径分别改成工具包 `feedback.cjs` 和该任务 `STATE.json` 的绝对路径。Windows 可用正斜杠。
3. 将需要的段落合并到目标项目 `.codex/config.toml`，保留原有配置。按宿主提示审核并开启新会话。

| 可独立启用的事件 | 实际行为 |
| --- | --- |
| SessionStart | 启动、恢复或压缩后，向模型提供目标、进度、下一步、约束、否决方案和未完成要求。摘要最多截取 2400 个字符。 |
| Stop | 遇到 pending 或 failed 时，请求再检查一次。已因 Stop 继续过的回合不会反复拦截。仅剩 blocked 时提示说明原因。 |

文件不存在时跳过，格式异常时提示。Hook 只读取已保存的状态。重要决策或阶段结束时仍需更新检查点。长摘要可能截断，恢复后要读完整文件。多个并行任务不要共用固定路径，交付后移除对应配置。

## 首次验收统计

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
