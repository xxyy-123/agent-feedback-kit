# 从一次返工到一条可执行的检查

以 [98ba57b](https://github.com/xxyy-123/agent-feedback-kit/commit/98ba57b932e815632d1b02fcf23883015c8c3400) 为对照。建议先在仓库根目录用 Node 20+ 运行 `node eval/replay.cjs`。它用脱敏的真实错误答案和更正答案离线回放，最后重新引入错误，检查旧证据是否失效。不会请求模型。

## 哪些问题能被拦下

| 来源 | 风险 | 防线和复查入口 |
|---|---|---|
| DSH 实测 | 旧约定没有出现在新任务中，首答遗漏约定 | [回放](../eval/replay.cjs) 用独立断言检查输出。[先导试验](../eval/PILOT.md) 区分首答和纠正 |
| 教学示例 | 翻页时丢失筛选条件 | [分页示例](../tests/regression/demo.cjs) 同时保留相邻正例，排除无关失败 |
| 交互边界 | 用户暂停时仍被催交，重复 Stop 又读取损坏记录 | [Hook 测试](../test-guard-hooks.cjs) 检查暂停、恢复和重复调用 |
| DSH 生命周期 | 过期消息触发提醒，恢复时重复注入 | [按需触发测试](../adapters/dsh/test/on-demand.test.mjs) 检查事件和会话边界 |
| 运行时缺陷 | 子进程分块拆开中文字符 | [桥接测试](../adapters/dsh/test/bridge.test.mjs) 检查跨块解码 |
| AGY 安装边界 | 项目授权范围和目录别名处理错误 | [安装测试](../adapters/antigravity/test/install-setup.test.mjs) 检查隔离和路径处理 |
| 本轮兼容性问题 | Node 20 测试发现时参数被当成 CLI 命令 | [回归工具测试](../tests/regression/review.test.cjs) 在两版 Node 上运行 |
| 本轮 API 缺陷 | 稀疏参数数组绕过参数检查 | [属性检查](../tests/properties/check.cjs) 对照独立模型 |
| 人工注入 | 改坏状态转换后测试仍通过 | [变异检查](../tests/properties/mutations.cjs) 要求四个故意引入的错误全部被发现 |

## 怎样审查下一次修复

1. 先看用户约定能否写成明确断言。类型能表达的约束交给编译器，静态模式交给 Lint，业务行为用测试，宿主时机用 Hook。
2. 按[防复发教程](failure-review.md)确认旧实现因目标断言失败，修正后用原测试复跑，再跑关联套件。审查者仍需核对断言是否真的覆盖用户要求。
3. 把检查接入项目的[持续集成](../.github/workflows/ci.yml)。本仓库的工作流只覆盖本仓库。其他项目需自行决定哪些规则长期启用。
4. 查看[有界验证范围](invariants.md)和[性能基线](../eval/PERFORMANCE.md)。压力测试、人工变异和真实用户返工率分别计量。
