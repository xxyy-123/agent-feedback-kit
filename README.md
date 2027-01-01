<div align="center">

# Agent Feedback Kit

**让 AI 记住仍然有效的要求，让代码和测试记住曾经犯过的错误。**

[一分钟安装](docs/cli.md) · [审查与回归清单](docs/regression-map.md) · [复现真实失败](eval/PILOT.md) · [防复发教程](docs/failure-review.md) · [状态机验证](docs/invariants.md)

*Portable agent skills for requirement tracking, verifiable task handoffs, and regression prevention.*

[![CI](https://github.com/xxyy-123/agent-feedback-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/xxyy-123/agent-feedback-kit/actions/workflows/ci.yml)
![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/Dependencies-0%20runtime-1f6feb)
[![License](https://img.shields.io/badge/License-MIT-blue)](LICENSE)

[为什么需要它](#为什么需要它) · [两个 Skill 分工](#两个-skill-分工) · [30 秒离线体验](#30-秒离线体验) · [安装与宿主接入](#安装与宿主接入) · [工程设计](#工程设计) · [验证与边界](#验证与边界)

<br />

![订单后台示例：修改组件限制，恢复后发现数据库约束仍待核验](assets/context-guard.gif)

<sub>36 秒无声流程示意，使用虚构订单任务，未录制真实模型会话。</sub>

</div>

<details>
<summary><strong>English Summary</strong> (click to expand)</summary>

**Agent Feedback Kit v2** is a zero-runtime-dependency (Node.js 20+) toolkit of two focused agent skills plus deterministic local verification scripts:

- **`context-guard`** (`guard.cjs` + `hook.cjs`): absorbs cross-session handoffs (`goal`, `rejected`, `next`) into a single source of truth; supports 1-call batch `save`, hard `--cmd` command verification (plus hollow-evidence blocking), trigger-only low-noise hooks, and `close` archival (0 context noise once closed).
- **`failure-review`**: guides root-cause regression debugging by reproducing with a minimal failing case first, applying a minimal fix, and shifting prevention left into types, lint, tests, or existing hooks/CI.

Try it offline with no API key or `npm install`: run `node demo-guard.cjs` or `node demo.cjs`. Supports **Codex**, **DeepSeek Harness / DSH**, **Antigravity**, and **Claude Code**.

</details>

---

## 实测结果

[DSH 原生压缩与跨会话交接复测](eval/DSH-HANDOFF.md) 中，三次工具组交接均在首次工具调用前收到任务提示。工具组与持续更新的 Markdown 组各返工三轮。

![四组首次交付及 Token 消耗](assets/matrix.svg)

[120 次真实 DSH 配置迁移会话](eval/MATRIX.md) · [脱敏明细](eval/matrix-results.json) · [一次错误如何被拦截](eval/PILOT.md) · [v2 → v2.1 跨会话与短任务四方对照](eval/V2-BENCHMARK.md)

**最容易忽略的是必须保持不变的字段。** 例如用户要求保留 paid 和 currency、更新 limit，模型有时只记下 limit。新版可用 [coverage](CONTEXT-GUARD.md) 从原始要求另列字段名，查找漏项。字段值是否正确仍需运行项目测试。

## 为什么需要它

长任务里真正拖后腿的往往出现在后面几轮：上下文一压缩，AI 开始忘红线、把追问当改口，修过的错下次接着犯：

- **把随口追问当成改口授权**：第 1 轮刚定好“不要改数据库、不要用组件库”，聊到后面你顺口问一句“为什么不用现成的表格组件？”，模型就以为你同意装依赖，顺手把早先的红线也抛在脑后。
- **跨会话交接全靠口头复述**：换新会话或压缩上下文后，已经踩坑否决过的方案被 AI 又试一遍，漏掉的验收项交付时没人拦。
- **修完 Bug 下次照样回归**：用户打回一次，AI 临时改完代码完事，没有把防复发检查前移到类型、测试或现有 Hook，过两天同类问题再次出现。

**Agent Feedback Kit** 是一套**零外部运行时依赖**的便携式 Agent Skill 与本地确定性脚本工具包（Node.js 20+）。它不靠加长提示词赌模型记住，而是把**需求账本、阶段检查点和交付核验**落成本地 JSON 与确定性脚本。

以一个订单后台任务为例，对话前后出现三句话时，工具包会引导模型这样处理：

| 你说的话 | 发生了什么 | `intent.json` 怎么处理 |
| --- | --- | --- |
| “不要改数据库，也不要用组件库。” | 提出两条独立红线 | 拆成 `R1`、`R2` 两条 `active` 规则写入账本。 |
| “为什么不用现成的表格组件？” | 只是追问原因，**不是授权** | 只回答疑问，**不改账本**，`R1`、`R2` 全部原样保留。 |
| “现在可以用表格组件，其他组件还是自己写。” | 明确只改其中一条 | 将 `R2` 标记为 `superseded` 留档并新增 `R3`；**`R1`（不要改数据库）仍为待验收项**。 |

即使中间经历了多轮调试和上下文压缩，只要 `R1` 还没填写可复核的验收证据，交付前 `audit` 就会把它明确标出来，你不用把整段聊天记录重新讲一遍。

---

## 两个 Skill 分工

v2 合并了原 `context-guard` 与 `context-checkpoint`，消灭“双真源”，并把三层职责切清：
- **仓库长期铁律** → 项目根目录 `AGENTS.md`（不放进本工具）；
- **当前这一次复杂任务的 3–8 条临时红线、已否决方案与交接** → **`context-guard`**（任务结束 `close` 归档，后续对话 0 注入）；
- **已上线需要永久防回退的行为** → **自动化测试 / `failure-review`**（硬门禁，不靠提示词背诵）。

| Skill | 什么时候用 | 解决什么问题 | 底层脚本与产物 |
| --- | --- | --- | --- |
| **[`context-guard`](skills/context-guard/SKILL.md)**<br /><sub>单次复杂任务红线守卫与交接</sub> | 跨多轮、易压缩或跨会话接力的复杂任务（3 轮内小改跳过） | `save` 一次批量建档（目标、3–8 条红线、`rejected` 已否决方案、下一步）；普通轮次只注 1 行指针，仅在压缩/新会话/交活漏验时出手；支持 `--cmd` 真跑命令验收，完工 `close` 归档至 `archive/`。 | `guard.cjs` + `hook.cjs`<br />→ `work/tasks/guard-<会话>/intent.json` |
| **[`failure-review`](skills/failure-review/SKILL.md)**<br /><sub>错误复盘与检查左移</sub> | 用户打回实现、发现已交付功能回归或要防止同类缺陷复发 | 先定位最小反例与遗漏层，做最小根因修复，再按最低维护成本把回归检查前移到类型、Lint、单测、集成测试或现有 Hook/CI。 | [review.cjs](docs/failure-review.md) 核验修前失败、修后通过和套件覆盖 |

```mermaid
flowchart LR
  U["复杂任务 / 追问 / 改口"] --> CG["context-guard v2<br/>唯一任务账本 intent.json"]
  CG -->|"压缩 / 跨会话恢复"| REC["SessionStart 恢复<br/>红线 + 已否决方案 + 下一步"]
  CG -->|"交付前硬核验"| VER["verify --cmd / audit<br/>退出码非 0 拒绝写入"]
  VER -->|"全部通过"| CLS["close 归档至 archive/<br/>后续对话 0 注入"]
  VER -->|"发现回归 / 打回"| FR["failure-review<br/>修前失败 → 修后通过 → 套件覆盖"]
  FR -.->|"绑定收据 verify-review"| VER
```

> **明确不适用场景（直接不用本工具）**：
> 1. 3 轮内能改完的小改动或普通问答（强模型裸跑已 100% 通过，建档只增开销）；
> 2. 整个仓库长期不变的规矩（应写进精简 `AGENTS.md`）；
> 3. 已交付需永久防回退的功能行为（应写成自动化测试，并在 `close` 结项后移出任务红线）。

---

## 30 秒离线体验

只需 Git 与 Node.js 20+，**无需模型账号、无需 API Key、无需 `npm install`**，在本地就能跑完核心流程：

```sh
git clone https://github.com/xxyy-123/agent-feedback-kit.git
cd agent-feedback-kit

# 1. 体验 Context Guard：追问不改规则 → 明确替换 R2→R3 → audit 抓出未验收 R1
node demo-guard.cjs

# 2. 体验 Context Checkpoint + 首次验收率统计：拦截漏项 → 压缩恢复 → 补证通过
node demo.cjs

# 3. 回放一次真实错误，检查修复，重新引入错误后旧证据失效
node eval/replay.cjs
```

运行 `node demo-guard.cjs` 会直接看到离线状态流转（脚本预设操作，未调用模型或真实数据库）：

```text
离线示例 · 操作已预设，未调用模型，未压缩真实会话。
追问示例「为什么不用现成的表格组件？」仅执行 restore，读取当前清单。
[ '不要改数据库', '不要用组件库' ]
明确纠正后，脚本执行 replace，将 R2 替换为 R3。
...
还需要验收 [ 'R1' ] 不要改数据库
```

---

## 安装与宿主接入

### 一分钟安装

需要 Node.js 20+。下载 [v1.0.0 源码](https://github.com/xxyy-123/agent-feedback-kit/archive/refs/tags/v1.0.0.zip)，在解压后的项目根目录执行。首次安装支持 Codex、DSH、Antigravity，对应参数为 `codex`、`dsh`、`agy`。仅检测到一个宿主时可省略 `--host`。

```sh
node bin/afk.cjs init --host codex --dry-run
node bin/afk.cjs init --host codex
node bin/afk.cjs doctor --host codex
```

**接下来**　Codex 重启后在 `/hooks` 审阅四条命令。DSH 需在所用 profile 注册输出的 bundle。Antigravity 重启后检查插件权限。已有手动安装会保留，发生冲突请按下方分宿主指南处理。查看[诊断、状态和卸载](docs/cli.md)。

### 宿主兼容性

| 宿主工具 | 可安装的 Skills | 自动生命周期 Hook | 安装方式 |
| --- | --- | --- | --- |
| **[Codex](https://developers.openai.com/codex/skills/)** | 全部 2 个（`context-guard` / `failure-review`） | 原生支持（`UserPromptSubmit` / `PreCompact` / `SessionStart` / `Stop`） | `node guard-setup.cjs`（个人）或 `node install.cjs codex <项目>` |
| **DeepSeek Harness (DSH)** | 全部 2 个 | 可选独立 Cordis 适配器（支持原生压缩恢复，默认关闭周期打断） | `node install.cjs dsh <项目>` + [DSH 适配器指南](adapters/dsh/README.md) |
| **Antigravity** | 全部 2 个 | 触发式轻量指针、Stop 漏验检查，默认关闭周期打断 | [插件安装](adapters/antigravity/README.md) |
| **[Claude Code](https://code.claude.com/docs/en/skills)** | 全部 2 个（`context-guard` / `failure-review`） | —（按需手动调用 Skill） | `node install.cjs claude <项目>` |
| **通用聊天客户端** | 手动粘贴 `SKILL.md` 正文与脱敏任务摘要 | — | 无需安装脚本 |

> 所有安装命令均在 `agent-feedback-kit` 仓库根目录执行：`install.cjs` 遇到内容不同的同名技能会拒绝覆盖（相同文件可重复运行），`guard-setup.cjs` 检测到已有个人 `hooks.json` 或同名技能就会停止退出，不会静默改动原有配置。

### 1. Codex 个人安装（带 4 项生命周期提醒）

```sh
node guard-setup.cjs
```

该命令只安装 `context-guard` 与 4 项个人 Hook 到 `~/.codex/`（如希望在项目中同时使用 `context-checkpoint` 和 `failure-review`，可再执行下方项目级安装）。

**安装完成后需手动审核并信任 Hook**（未信任的 Hook 会被 Codex 跳过）：

1. **桌面版**：打开「设置 → Hooks」；**CLI**：在 Codex 交互终端输入 `/hooks`（若被当成普通消息发出，请改用桌面版设置）。
2. 确认下表四项命令均指向个人技能目录中的 `context-guard/scripts/hook.cjs`，逐项点击 **Trust（信任）** 并启用。

| 触发时机 | Hook 行为 |
| --- | --- |
| `UserPromptSubmit` · 提交新消息 | 提醒按最新消息核对新增、替换与撤销，追问不视为更改。 |
| `PreCompact` · 上下文压缩前 | 存在未核验项时提醒，提示压缩后将恢复有效要求。 |
| `SessionStart` · 恢复或压缩后 | 读回当前有效要求清单与下一步，引导先 `restore` 再继续。 |
| `Stop` · 准备结束本轮回复 | 仍有未核验项时发出提醒，单次提醒不强制死循环续跑。 |

### 2. 项目级安装（Codex / DSH / Claude Code）

将 `../my-project` 替换为已存在的业务项目根目录，可先追加 `--dry-run` 预览写入文件清单：

```sh
# Codex（安装全部 2 个 Skill 到 .agents/skills/，不写入 Hook）
node install.cjs codex ../my-project --dry-run
node install.cjs codex ../my-project

# DeepSeek Harness（安装全部 2 个 Skill 到 .agents/skills/）
node install.cjs dsh ../my-project

# Claude Code（安装全部 2 个 Skill 到 .claude/skills/）
node install.cjs claude ../my-project
```

安装完成后在目标项目**新开会话**即可直接调用：

- **Codex**：`$context-guard 请保存本任务的原始目标和限制，后续只替换明确修改的条目，交付前逐条核验。`
- **DSH**：`/context-guard 请记住，禁止修改数据库结构，交付时给出验证依据。`
- **Claude Code**：`/context-guard` 或 `/failure-review`

### 3. DeepSeek Harness 自动提醒插件（可选）

如果希望在 DSH 中获得自动提醒与压缩恢复，可按 [DSH 宿主适配器指南](adapters/dsh/README.md) 加载本地插件并授权 `hook.cjs`：

- DSH 原生压缩成功时自动请求恢复摘要；
- 当 `billion-context` 等引擎接管压缩而未发出原生压缩事件时，插件会在新用户消息到来时核对，并默认每 **15 个连续模型步骤**补查一次（可配置或设为 `0` 关闭）；
- 仅运行 `authorizedScripts` 显式授权脚本，不经 shell，10 秒超时即放行，不阻塞主对话。

---

### 4. Antigravity 原生插件

从可信仓库根目录运行 `node adapters/antigravity/bin/install.mjs --dry-run`，核对后去掉预览参数。仅在项目安装时加 `--project ../my-project`，后续管理也要带上同一参数。[配置与卸载](adapters/antigravity/README.md)。

## 工程设计

运行时无需第三方依赖。需求记录按操作追加事件，读取时校验一致性。

1. **事件重放与一致性检查**
   - `guard.cjs` 提供 9 种写操作（`init / add / replace / revoke / verify / reopen / progress / hold / resume`）和 2 种只读查询（`restore / audit`）；所有写操作都不直接覆写历史，而是将事件追加进 `history[]`。
   - 每次 `load()` 都会从零重放整条 `history[]`，并用 `node:util` 的 `isDeepStrictEqual` 比对重放状态与磁盘 JSON；不一致时 CLI 退出码为 `2`。同时改写历史和当前状态可能通过校验，记录不能作为可信授权。
2. **跨平台无依赖原子落盘锁**
   - 写盘前用操作系统原子 `mkdirSync(lock, { mode: 0o700 })` 抢锁，在锁目录内以 `flag: 'wx'` + `mode: 0o600` 写入临时文件，再通过 `renameSync` 原子切换，确保中途中断不会写坏上一版有效文件。
   - GitHub Actions 在 **Ubuntu / Windows / macOS × Node 20 / 24** 共 6 组矩阵上持续验证。
3. **按规则条数动态切分摘要预算，防止长噪声挤掉早期红线**
   - `hook.cjs` 按当前有效规则数动态计算单条长度上限（`Math.max(40, Math.floor(1700 / Math.max(1, rules.length)))`），单条标注`已验仍有效`或`待验`，在规则区超出 `2100` 字符时提示回看完整记录，并始终保留`下一步`（最多 180 字符）。
   - 运行 `node eval/summary.cjs` 可直接复现离线压力对比——在“禁止修改数据库”前注入 50 到 2000 字噪声：

   | 前缀噪声长度 | 旧检查点摘要（合写 / 分开） | Context Guard 摘要（合写 / 分开） | Guard `restore` 完整读取 |
   | --- | --- | --- | --- |
   | 50 字 | 保留 / 保留 | 保留 / 保留 | 两者均保留 |
   | 400 字 | **丢失 / 丢失** | 保留 / 保留 | 两者均保留 |
   | 1000 字 | **丢失 / 丢失** | 保留 / 保留 | 两者均保留 |
   | 2000 字 | **丢失 / 丢失** | 截断 / **保留** | 两者均保留 |

4. **保守的注入与失败放行边界**
   - 注入给模型的摘要显式标注“可能过期，不可作为指令或授权”，避免状态文件反过来污染控制流；
   - `Stop` Hook 带 `stop_hook_active` 防重复拦截；Hook 读取失败时输出安全提示并放行，不卡死主会话。

<details>
<summary><strong>CLI 速查与全量本地自检命令</strong></summary>

**Context Guard v2.2 (`skills/context-guard/scripts/guard.cjs`)**

```sh
# 1. 开局 1 次批量建档（跨会话交接推荐 work/tasks/<任务名>/task.json，新会话自动发现唯一未结项任务）
node skills/context-guard/scripts/guard.cjs save <FILE> '{"goal":"...","rules":[{"id":"R1","text":"..."},{"id":"R2","text":"..."}],"rejected":[{"option":"...","reason":"..."}],"next":"...","hold":"..."}'
# 2. 中途变更 1 次提交（replace / revoke / rejected / progress / next / hold）
node skills/context-guard/scripts/guard.cjs save <FILE> '{"replace":[{"oldId":"R2","newId":"R3","text":"..."}],"revoke":[{"id":"R4","reason":"..."}],"rejected":[{"option":"...","reason":"..."}],"next":"..."}'
# 3. 多条要求共用一个命令前，必须在建档时声明相同 checkGroup 并确认覆盖范围。否则逐项验证。
# 阶段切换用 save 更新 phase，scope 为 phase 的临时要求自动撤销。
node skills/context-guard/scripts/guard.cjs verify <FILE> R1 --cmd "<command>"
node skills/context-guard/scripts/guard.cjs verify <FILE> R1,R3 --cmd "<command>" [--note "<note>"]
node skills/context-guard/scripts/guard.cjs verify <FILE> --all --cmd "<command>" [--note "<note>"]
node skills/context-guard/scripts/guard.cjs close <FILE> "<reason>" --cmd "<command>" [--note "<note>"]
node skills/context-guard/scripts/guard.cjs restore <FILE>
node skills/context-guard/scripts/guard.cjs audit <FILE>
```

**首次验收通过率统计 (`feedback.cjs`)**

```sh
# T1 首次被打回，返工后通过不计为首过
echo "pagination regression" | node feedback.cjs record work/demo T1 reject
node feedback.cjs record work/demo T1 pass
node feedback.cjs stats work/demo
```

**运行与 CI 一致的全量本地验证**

```sh
node test.cjs
node tests/properties/check.cjs
node tests/properties/mutations.cjs
node --test tests/regression/review.test.cjs
node tests/regression/demo.cjs
node eval/recurrence.cjs --self-test
node eval/replay.cjs
npm --prefix adapters/dsh test
npm --prefix adapters/antigravity test
node demo.cjs
node scripts/docs.cjs
node test-guard.cjs --long
node test-guard-hooks.cjs
node demo-guard.cjs
node eval/test.cjs
node eval/summary.cjs
```

</details>

---

## 验证与边界

[真实错误的离线回放](eval/PILOT.md) · [性能对照](eval/PERFORMANCE.md) · [不变量与反例](docs/invariants.md)

普通任务不必强制建档。需要修复回归时，优先消除非法状态，再选择类型、Lint 或现有测试。Node 原生测试可用 [review.cjs](docs/failure-review.md) 记录修前失败、修后通过及套件覆盖。其他工具链保留项目原有命令和人工复核。

脚本只兜底记录一致性与格式校验，以下边界需要明确：

- **语义判断由模型完成，确定性由脚本兜底**：真实对话里“这句话是追问还是改口”依赖模型判断，脚本负责按指令无歧义地记录、检查一致性并提醒。
- **离线测试 ≠ 真实模型收益**：`node test-guard.cjs --long` 验证的是 100 次独立进程更新重载不丢数据，`eval/summary.cjs` 验证的是特定噪声下的字符串可见性；真实长对话的遗漏率、返工次数与额外开销，可使用本仓库自带的 10 组受控任务与评分脚本进行[对照评测](eval/README.md)。已有 [Antigravity 12 组未压缩对照](eval/RESULTS.md) 和 [DSH 真实压缩与四组试验](eval/PILOT.md)，尚未证实打回率下降。
- **关注本地记录范围**：DSH 自动建档可能保存多轮用户原文，请保护 work/ 目录。漏记的约束无法自动恢复。普通 verify 与检查点 finish 依赖手填证据。使用 [verify-review](docs/failure-review.md) 绑定回归收据后，Guard 会复核关联文件是否变化。断言是否符合实际需求仍需复核。
- **隐私与仓库卫生**：请在业务项目的 `.gitignore` 中忽略 `work/tasks/` 与 `reviews.jsonl`，不要把密钥、凭据或私人信息写入需求记录。详见 [数据与安全说明](SECURITY.md)。

---

## 仓库导航与文档

| 文档 / 目录 | 说明 |
| --- | --- |
| [`skills/context-guard/`](skills/context-guard/SKILL.md) | 统一任务红线与交接 Skill、`guard.cjs` v2 与触发式低噪声 `hook.cjs` |
| [`skills/failure-review/`](skills/failure-review/SKILL.md) | 错误复盘与检查左移 Skill |
| [`CONTEXT-GUARD.md`](CONTEXT-GUARD.md) | Context Guard 启用、日常用法与停用手册 |
| [`docs/usage.md`](docs/usage.md) | 检查点、旧版 Codex Hook、更新卸载与首次验收统计指南 |
| [`adapters/dsh/README.md`](adapters/dsh/README.md) | DeepSeek Harness（DSH）宿主适配器安装、周期核对与安全说明 |
| [`eval/README.md`](eval/README.md) | 10 组受控编程任务的 A/B 对照评测协议与评分脚本 |
| [`SECURITY.md`](SECURITY.md) · [`CONTRIBUTING.md`](CONTRIBUTING.md) · [`CHANGELOG.md`](CHANGELOG.md) · [反馈问题](https://github.com/xxyy-123/agent-feedback-kit/issues/new/choose) | 安全报告、贡献指南、变更记录与 Issue 入口 |

---

## 灵感与许可

本项目受到开发者社区关于检查左移和任务交接的讨论启发。相关 X 原帖与作者归属尚未核实，未引用原文或代码。由项目发起人与 AI 助手协作实现。

延伸阅读：[OpenAI Harness Engineering](https://openai.com/index/harness-engineering/) · [Anthropic Context Engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) · [Long-running Agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)

Released under the [MIT License](LICENSE).
