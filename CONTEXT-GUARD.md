# Context Guard

用于同一 Codex 任务中的长期要求和用户纠正。需要 Node.js 20+。

## 启用

已安装个人版时跳过安装步骤。在 Codex CLI 输入 `/hooks`，核对指向个人目录下 context-guard/scripts/hook.cjs 的四项定义后按需信任。未审核时可直接说「$context-guard 请记录并核对本任务用户要求」。已有会话若未刷新技能，请打开新会话。

个人版首次安装在工具包根目录执行 `node guard-setup.cjs`。如已有个人 hooks.json 或同名技能，安装器会退出，避免覆盖。

## 怎么用

在复杂任务中明确提出要求。Skill 引导助手将目标、限制和后续纠正保存在当前工作目录 work/tasks/guard-会话编号/intent.json。普通问句不会由脚本变成新约束。实际语义提取和变更判断由模型完成。请在业务项目中忽略 work/tasks/，不要放入密钥或私人数据。

- UserPromptSubmit 提醒核对本轮变化。没有自动保存全量对话。
- PreCompact 发现未验收项时提示。依靠之前持续写入的记录，不临时提取会话。
- SessionStart 在恢复和压缩后读回仍有效的要求与下一步。过长时按提示运行 restore。
- Stop 提醒未核验项，不强制继续。证据需实际核对，脚本只校验记录一致性。

换目录或另开对话时需明确提供原来的 intent.json 路径。一次任务一个会话。旧版 STATE.json 可保留，不会自动转换。

## 验证和停用

在包目录运行 `node test-guard.cjs --long` 和 `node test-guard-hooks.cjs`。前者做 100 次本地进度更新，后者用模拟事件测试隔离和摘要。均不调用模型。需要停用时在 /hooks 禁用对应项即可。历史记录独立保留。
