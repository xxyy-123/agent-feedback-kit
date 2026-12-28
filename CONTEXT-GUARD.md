# Context Guard

用于同一任务中的长期要求和用户纠正。需要 Node.js 20+。

Antigravity 用户请按 [原生插件指南](adapters/antigravity/README.md) 安装。DSH 用户请按 [DSH 适配器指南](adapters/dsh/README.md) 安装和授权，跳过下方 Codex 设置。

## 启用

个人版首次安装在工具包根目录执行 `node guard-setup.cjs`。如已有个人 hooks.json 或同名技能，安装器会退出，避免覆盖。

1. **桌面版**进入「设置 → Hooks」。**CLI** 在 Codex 交互终端输入 `/hooks`。如果聊天窗口只发出了一条消息，直接打开桌面设置。
2. 核对下方四个事件的命令都指向个人技能目录里的 `context-guard/scripts/hook.cjs`，逐项选择 Trust（信任）。启用但未信任的 Hook 不会运行。
3. 确认需要的项都已启用且受信任。未审核时可手动调用「$context-guard 请记录并核对本任务用户要求」。已有会话若未刷新技能，请打开新会话。

## 怎么用

下面四个事件描述 Codex 的行为。只讨论方案时可用 `hold <文件> <原因>` 暂停 Stop 提醒，进入交付验收时执行 `resume <文件>`。首次 verify 也会解除暂停。暂停不改变待验项，不会让 audit 自动通过。安装新版时请核对实际授权的脚本支持这些操作，更新仓库不会改动已安装副本。

在复杂任务中明确提出要求。Skill 引导助手将目标、限制和后续纠正保存在当前工作目录 work/tasks/guard-会话编号/intent.json。普通问句不会由脚本变成新约束。实际语义提取和变更判断由模型完成。请在业务项目中忽略 work/tasks/，不要放入密钥或私人数据。

- UserPromptSubmit 提醒核对本轮变化。尚未建档时会过滤部分简短问句。已有记录时追问和改口会得到不同核对提示，脚本不会据此自动改写要求。
- PreCompact 发现未验收项时提示。依靠之前持续写入的记录，不临时提取会话。
- SessionStart 在恢复和压缩后读回仍有效的要求与下一步。过长时按提示运行 restore。
- Stop 提醒未核验项和失效的回归证据，不强制继续。文字证据需另外核实。

换目录或另开对话时需明确提供原来的 intent.json 路径。一次任务一个会话。旧版 STATE.json 可保留，不会自动转换。

## 复杂任务启动与恢复

例如“实现分页并测试，必须保留原筛选”会收到分步建档提示。“为什么不取消筛选？”只触发核对。“改为仅保留付款筛选”提示检查应该替换哪一条。中英文关键词只用于提示，可能误判。用户最新消息和完整上下文决定最终处理。

默认由助手确认任务范围和写入权限后建档。在可信且可写的工作区，可以为启动宿主的进程设置环境变量 `AFK_AUTO_INIT=1`。支持传递该变量及原始消息的 UserPromptSubmit 在识别到复杂任务时会自动创建**空记录**，不保存提示词。未提取任何要求的空记录不能通过 audit。移除该变量并重启宿主可停用。DSH 另有独立的两步自动启动逻辑，会存储原始用户消息，详见 [DSH 说明](adapters/dsh/README.md)。

原生压缩后，SessionStart 提供最近进度、下一步和有效约束。仍应先 restore，确认任务匹配后再继续。没有原生压缩事件的宿主只能借助周期提醒或下一次用户消息核对，不会在固定百分比强制压缩。

## 绑定回归测试

在可信项目中按[防复发教程](docs/failure-review.md)产生 red、green、suite 三份收据。确认目标断言确实能验证该需求，再从**同一项目根目录**执行。以下示例假设两个技能并排安装在 `.agents/skills`，已有 R1 和 pagination 案例。

```sh
node .agents/skills/context-guard/scripts/guard.cjs verify-review work/tasks/demo/intent.json R1 pagination
node .agents/skills/context-guard/scripts/guard.cjs restore work/tasks/demo/intent.json
node .agents/skills/context-guard/scripts/guard.cjs audit work/tasks/demo/intent.json
```

只有显式执行 verify-review 才会调用固定相邻路径的 `failure-review/scripts/review.cjs audit`。旧版独立安装器 `guard-setup.cjs` 只安装 context-guard，需要另行安装配套技能。成功绑定会解除 hold。Hook、restore 和 audit 只读复核三份收据的摘要、套件跟踪的源码与测试文件、Node 版本，不执行记录中的命令，不重跑测试。文件发生变化或无法核对时，该条变回待验，restore 显示 `stale: true`，原记录保持不变。若是正常代码变化，使用新案例重跑回归验证并重新绑定。所有读取均有成本，大型套件宜关联聚焦的测试范围。

普通 verify 只保存人工证据，不能直接覆盖已绑定的收据。确有理由改变验收方式时，先执行 `reopen <文件> <id> <原因>`。本地摘要无法防止有人同时改写证据和记录，也不覆盖未列入套件的文件、新增测试或外部服务行为。

## 验证和停用

在包目录运行 `node test-guard.cjs --long` 和 `node test-guard-hooks.cjs`。前者做 100 次独立进程更新和重载，后者用模拟事件测试隔离和摘要。两者均不调用模型，不能据此推断 100 轮真实对话的表现。参阅[对照评测](eval/README.md)。

需要停用时，在桌面版「设置 → Hooks」或 CLI 的 `/hooks` 中禁用对应项。历史记录独立保留。

## 保留字段是否漏记

在配置迁移中，模型有时仅记录变化的字段。请从原需求独立列出必须保留和替换的字段，在项目目录运行 `node <脚本目录>/guard.cjs coverage <记录文件> paid currency limit`。命令只读取当前有效条目，缺失名称时列出 missing 并返回 1。一次最多 64 个简单英文字段名，区分大小写。核对列表也可能遗漏，值、否定词和语义仍需单独检查。
