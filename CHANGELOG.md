# 变更记录

## 1.0.0

- [120 次 DSH 配置迁移会话](eval/MATRIX.md) 分别记录模型提取和首答，新增 coverage 复查保留字段。

- 新增[统一安装入口](docs/cli.md)。支持预览、状态、恢复诊断与按安装收据卸载。
- 复杂请求可选择自动建空档，混合追问与变更分开提示。回归收据或关联文件变化会让绑定的验收项重新待验。
- 复盘工具新增 plan，为一次性任务、已有检查和长期规则选择不同处理方式。

- 新增 [防复发证据核验](docs/failure-review.md)、[状态机验证](docs/invariants.md) 和 [DSH 小样本实测](eval/PILOT.md)。
- 两个宿主共享脚本执行与输出解析，修复分块中文损坏。减少已续行 Stop 的状态读取和 DSH 批量消息的重复查找。
- 补齐 Antigravity 安装说明、hold/resume 和项目安装文件。

### 已有宿主能力

- 新增 [Antigravity 插件](adapters/antigravity/README.md)，支持每轮核对、周期提醒和结束前检查，按项目隔离授权配置。
- Context Guard 新增 `hold <reason>` 与 `resume` 操作：在方案讨论或暂不交付阶段暂停 Stop 催促，并在执行 `verify` 或 `resume` 时自动恢复（仅在使用 `hold` 时写入可选 `hold` 字段，完全兼容旧版 `intent.json`）；补充防未来时态证据与小任务降开销指引，修复 Windows 非特权环境下 Antigravity 适配器目录链接测试的 `EPERM` 误报。

## DeepSeek Harness

- 适配器 0.4.1 修复自动启动在“多轮逐步澄清”任务中不生效的问题：尚未建档时，保留并累计该
  根会话此前已准入的真实用户提示，不再在 turn 结束时丢弃。之后任一真实用户轮次在同一
  turn 连续进入两次无用户续步时，用按轮次分组的累计原文创建 `initial-request`；不同轮次
  不能消费旧候选，仍只在该续步触发一次。启动后的自动核对说明原文只是摘录、不是已拆分的
  要求表；通用提醒也明确一次性说明、邀请确认与“当前先别交付”只在本轮有效，后续指令
  改变旧要求时应替换或撤销，避免模型把已完成的小声明留作长期约束并机械反复验收。
  同一提示批次多条与跨轮次原文均保留；记录的并发所有者不会被覆盖或误称为由本次候选建立。
  不改变 `autoStart: false`、已有记录后的核对/周期/压缩行为，也不改变共享脚本或
  Codex/Antigravity 适配器；自动启动现在可能保存同会话启动前的较早短问答，敏感的
  未建档内容应先清理或关闭 `autoStart`，见 [DSH 适配器说明](adapters/dsh/README.md)。
- 适配器 0.4.0 默认让长任务自动启动 Context Guard（`autoStart: true`）：根会话尚无记录时，
  已准入的真实用户提示若在同一轮又连续进入**两次**没有新用户输入的模型步骤（通常为两次工具
  调用后），适配器用**原始提示文本**创建标准
  会话记录并调用一次真实 `UserPromptSubmit` 做初次核对；纯一问一答不建档，后续 turn/后台
  步骤不能消费旧候选。设置 `"autoStart": false` 可恢复 0.3.x 的严格“已有记录才运行”模式。
  自动启动只影响 DSH 适配器，不改变共享 Skill 或 Codex/Antigravity 适配器；原始首条提示会落入
  当前项目的本地记录，迁移或分享项目前请检查或忽略 `work/tasks/`。
- DSH 自动启动加固：按 `role: "user"`、`source.kind: "user"` 识别用户输入；Web 提示的
  rpcId 可为证，但 headless CLI 的真实提示不带 rpcId，不能据此过滤；对已安装 timeline 源码
  中仅有的两个 user-role 固定模板（继续/移除任务树）作窄排除，运行上下文、技能目录、priority
  等其他来源按 source.kind 排除。该回退仍是模板匹配，不是通用来源认证。同批多条真实消息按顺序全部保留，避免后续 steer 覆盖初始要求；没有实际存在
  的授权脚本不建档；与 `guard.cjs` 共用 per-record 锁且不覆盖已有记录；非文本附件写可见占位符，
  不再宣称保存原附件。自动启动门槛由一次工具续步提高到两次，真实 DSH 冒烟发现一次工具查询会
  触发建档、Stop 提醒和 6 个模型步骤，因此提高门槛。后续真实 DSH 0.3.0-rc.5 复测还发现
  headless CLI 的真实提示没有 rpcId，最初只认 rpcId 的实现导致 CLI 完全漏触发；已改为上述
  兼容识别并加入 CLI 形态与 timeline 实际模板的回归测试。
- 适配器 0.3.0 默认按需启用（`requireGuardState: true`）：只有当前会话已有 Context Guard 记录时
  才运行 Hook，无记录时不再启动子进程或注入通用提醒；保留建档后的每轮核对、15 步兜底、原生压缩
  恢复与 Stop 防循环。子会话不会借用父会话记录。该开关只在 DSH 适配器中生效，不改变共享 Skill
  或 Antigravity/Codex 适配器；需要旧行为时显式设 `requireGuardState: false`。
- DSH 适配器为每条 Hook 消息记录 `intent.json` 的代际：记录删除/重建时撤回或过滤旧 inbox
  消息，较慢的 SessionStart、Stop、压缩恢复 Hook 返回后重新核对代际，旧代际输出不得送入
  新记录；`agent/disposed` 也会清理待恢复定时器。
- 新增可选的 [DSH 适配器](adapters/dsh/README.md)，支持原生压缩恢复和定期核对。修复 DSH 单独安装缺少 Context Guard 的问题。
- 适配器 0.2.1 在脚本超时时立即放行，避免等待进程关闭。

## Context Guard

- 新增长任务要求记录、明确替换与撤销、恢复和逐项验收。
- 新增 Codex 个人安装和四项可选提醒。旧版 STATE.json 继续可用。

## 离线演示与安装预览

- 增加离线演示、可复用的订单样例和安装预览。
- 修复长进度描述导致恢复摘要丢失未完成项的问题，保留下一步并提示截断。
- 增加跨平台测试、文档链接检查、贡献流程和反馈模板。
- 已安装的两个 Skill 不需要重装。Hook 用户更新工具包目录中的 feedback.cjs 即可使用新摘要。

## 初始公开版本

[查看源码](https://github.com/xxyy-123/agent-feedback-kit/tree/a6fe2ffedb4ad91d5e85127ad8a2263ddb40de4c)

- 提供错误复盘、上下文检查点、项目级安装器、可选 Codex Hook 和首次人工验收统计。
