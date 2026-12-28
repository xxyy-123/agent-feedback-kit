# 让修复留下可执行的检查

订单翻页后丢了付款筛选。把“翻页别忘了筛选”写进文档，下一次仍然需要人或模型记得检查。改成可执行断言后，即便换一个全新会话，项目的常规测试也能发现复发。

先从工具包根目录运行以下命令。只需要 Node.js 20+。演示在临时项目里运行真实代码和测试，结束后清理临时目录。

```sh
node tests/regression/demo.cjs
node --test tests/regression/review.test.cjs
```

| 阶段 | 演示中应该看到什么 |
| --- | --- |
| red | 原实现只保留页号，筛选断言失败，翻页正例通过 |
| green | 返回新页号时保留筛选字段，同一文件的两个用例都通过 |
| suite | Node 自动发现上述两个用例和一个相邻用例，三个都通过 |
| audit | 证据顺序及文件摘要一致。再次改动源码后，旧证据被拒绝 |

这是受控缺陷复现。演示没有测量真实用户打回率。

## 先决定要不要增加检查

复盘时，先从用户原始约定判断适用范围。在可信项目根目录用 `plan` 查看建议。这个命令只读，不执行项目代码，不创建收据。下例中的文件名和用例名应替换成项目实际值。

```sh
node .agents/skills/failure-review/scripts/review.cjs plan behavior once "本次导出使用日元"
node .agents/skills/failure-review/scripts/review.cjs plan behavior repeat "paging retains filters" test/paging.test.cjs test/orders.test.cjs
```

第一条返回 `task-only`。这次导出用日元，只需核对本次结果。第二条查找会持续生效的翻页约定。假设已有用例命中，返回 `review-existing`，并列出每个命中文件的首个匹配行。先在有缺陷的实现上跑这个用例。如果已经能捕获故障，就去查漏跑的 CI 或 Hook。如果漏了某一类反例，先考虑扩展现有输入集合。

| 选项 | 适用场景 | 优先检查 |
|---|---|---|
| `type` | 非法类型或状态 | 类型系统 |
| `static` | 调用模式、依赖方向 | Lint |
| `behavior` | 业务输出 | 单元测试 |
| `contract` | 跨模块、接口约定 | 契约测试 |
| `operation` | 操作顺序、遗漏步骤 | 已有 Hook |
| `build` | 打包或交付 | CI |
| `convention` | 长期且无法机器判定的约定 | 人工审阅后考虑 AGENTS.md |

扫描使用区分大小写的字面匹配，字母、数字、下划线、点和连字符视为标识的一部分。请用项目已有规则 ID 或用例全名，文件须为项目内的 UTF-8 文本。未指定文件时返回 `inspect`，表示尚未调查。确认项目没有相关文件时才能用 `--empty` 代替文件清单。没有命中时返回 `candidate`，人工约定返回 `manual-review`。注释可能命中，同义名称和动态生成的用例可能漏掉，仍需审阅实际覆盖范围。

要复查防复发效果，运行上面的 `node --test tests/regression/review.test.cjs`。测试在临时项目中查找并复用已有翻页用例，完成修复和审计后再次换回原缺陷实现。相同断言必须再次失败，且相邻正例仍需通过。

## 在业务项目使用

在可信的业务项目根目录运行。以下假设项目级技能位于 `.agents/skills/`，将脚本路径、案例编号、用例名、测试和源码文件换成实际值。先确认工作区和执行权限。不要运行来历不明的测试。测试代码拥有当前进程的文件与网络权限。

1. 先锁定用户要保留的行为。将最小反例与相邻正常输入各写成一个顶层 `node:test` 测试，在反例中用 `node:assert/strict` 直接断言用户关心的结果。检查测试本身，确认没有人为制造失败。
2. 修复前记录失败。列出所有计划修改的现有生产源码文件，文件必须位于项目内，且路径不得通过链接。

```sh
node .agents/skills/failure-review/scripts/review.cjs red paging-01 test/paging.test.cjs "paging retains filters" src/paging.cjs
```

3. 查看真实断言的预期值、实际值和调用栈，确定它复现了报告的缺陷。CLI 只存分类与摘要，需要查看详细输出时可直接运行 `node --test test/paging.test.cjs`。修复根因，保持用例不变。

```sh
node .agents/skills/failure-review/scripts/review.cjs green paging-01 test/paging.test.cjs
```

4. 运行常规测试。若项目使用 Node 的默认测试发现机制，选择 `--discover`。如果项目通过文件清单运行，改用实际文件清单，例如 `suite paging-01 test/paging.test.cjs test/orders.test.cjs`。两种方式均要求实际执行原来的目标用例和正常对照。清单模式不能证明清单完整。

```sh
node .agents/skills/failure-review/scripts/review.cjs suite paging-01 --discover
node .agents/skills/failure-review/scripts/review.cjs audit paging-01
```

5. 检查项目已有的测试脚本、提交 Hook 或 CI 是否真的包含新用例。在授权范围内补齐遗漏，并运行实际入口。提交修复、反例和自动执行入口。交付说明写明根因、反例、正例、执行结果、未覆盖情况。任务同时安装了本版 Context Guard 时，可运行 `node .agents/skills/context-guard/scripts/guard.cjs verify-review <记录路径> <要求编号> paging-01` 关联已审计的回归证据。

## 如何判定

- 所有命令成功退出码均为 0，失败为 1。`red` 成功指捕获到指定失败。CLI 要求唯一同名顶层用例、异常类型为 Node 断言错误、调用栈包含测试文件、至少一个通过的相邻顶层用例，且没有其他失败。模块缺失、普通异常或测试意外全通过均不能作为目标失败。任一阶段出现跳过或待办用例均拒绝出具收据。
- `green` 要求原测试文件内容未变，至少一个跟踪的生产文件发生变化，并且全部检查通过。`suite` 要求同一生产版本、原测试和对照通过，其他用例也都通过。每个测试设有 30 秒超时。复杂嵌套套件、其他框架或非文件式检查可沿用项目原本的证据流程。
- 本地收据位于 `work/failure-review/<id>/{red,green,suite}.json`。每个阶段拒绝覆盖已有收据。ID 用英文字母或数字开头，允许数字、字母、短横线和下划线，最多 64 个字符。内容包括 Node 版本、时间、目标用例名、相对路径、文件摘要、上一步收据摘要、状态及计数。不要把敏感信息放进名称，保持 `work/` 排除在版本控制外。
- `audit` 只检查本地收据、顺序、已记录测试文件和最终生产文件的当前摘要，不执行保存的命令。Node 版本变更、被跟踪文件漂移、缺少阶段或收据链不一致都会导致审计失败。新尝试请换 ID，以隔离副本恢复修前环境。不要回滚用户工作区。

## 证据界限

摘要用于发现意外变更。拥有本地写权限的人仍然可以重写整套记录。CLI 不能证明测试准确表达需求、断言根因、外部 CI 覆盖情况、完整依赖树或所有未来输入的正确性。未列出的依赖、后来新增的测试文件与外部服务不会自动纳入新鲜度检查。文件已修复且无法复现原始环境时，保留可用的回归测试并声明无法取得修前证据。
