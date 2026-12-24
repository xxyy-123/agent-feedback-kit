# Context Guard

用于同一任务中的长期要求和用户纠正。需要 Node.js 20+。

DSH 用户请按 [DSH 适配器指南](adapters/dsh/README.md) 安装和授权，跳过下方 Codex 设置。

## 启用

个人版首次安装在工具包根目录执行 `node guard-setup.cjs`。如已有个人 hooks.json 或同名技能，安装器会退出，避免覆盖。

1. **桌面版**进入「设置 → Hooks」。**CLI** 在 Codex 交互终端输入 `/hooks`。如果聊天窗口只发出了一条消息，直接打开桌面设置。
2. 核对下方四个事件的命令都指向个人技能目录里的 `context-guard/scripts/hook.cjs`，逐项选择 Trust（信任）。启用但未信任的 Hook 不会运行。
3. 确认需要的项都已启用且受信任。未审核时可手动调用「$context-guard 请记录并核对本任务用户要求」。已有会话若未刷新技能，请打开新会话。

## 怎么用

在复杂任务中明确提出要求。Skill 引导助手将目标、限制和后续纠正保存在当前工作目录 work/tasks/guard-会话编号/intent.json。普通问句不会由脚本变成新约束。实际语义提取和变更判断由模型完成。请在业务项目中忽略 work/tasks/，不要放入密钥或私人数据。

- UserPromptSubmit 提醒核对本轮变化。没有自动保存全量对话。
- PreCompact 发现未验收项时提示。依靠之前持续写入的记录，不临时提取会话。
- SessionStart 在恢复和压缩后读回仍有效的要求与下一步。过长时按提示运行 restore。
- Stop 提醒未核验项，不强制继续。证据需实际核对，脚本只校验记录一致性。

换目录或另开对话时需明确提供原来的 intent.json 路径。一次任务一个会话。旧版 STATE.json 可保留，不会自动转换。

## 验证和停用

在包目录运行 `node test-guard.cjs --long` 和 `node test-guard-hooks.cjs`。前者做 100 次独立进程更新和重载，后者用模拟事件测试隔离和摘要。两者均不调用模型，不能据此推断 100 轮真实对话的表现。参阅[对照评测](eval/README.md)。

需要停用时，在桌面版「设置 → Hooks」或 CLI 的 `/hooks` 中禁用对应项。历史记录独立保留。
