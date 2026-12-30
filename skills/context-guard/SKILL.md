---
name: context-guard
description: 跨多轮、易压缩或跨会话的复杂任务红线守卫，保存 3–8 条临时红线、已否决方案与交付验收，完成后归档清零。3 轮内小改、长期仓规与永久防回退请分别直接处理、写 AGENTS.md 或写测试。
---

# Context Guard v2.1

只管当前这一次复杂任务的临时红线与交接，完工 `close` 归档闭嘴。

## 3 类直接跳过
1. 3 轮内小改或问答：直接做。
2. 仓库长期规矩：写 `AGENTS.md`。
3. 已上线防回退行为：写自动化测试。

## 极简调用（单任务 2–4 次命令，禁逐条拆调）

入口：`node "<本技能目录>/scripts/guard.cjs" <操作> <文件> [参数]`
跨会话交接存 `work/tasks/<任务名>/task.json`（新会话自动发现唯一未结项任务）；同会话用 Hook 路径。

1. **开局 1 次 `save`**：一次写入 `goal`、3–8 条 `rules`、`rejected`、`next`（暂不交付加 `hold`）：
   `save <文件> '{"goal":"...","rules":[{"id":"R1","text":"..."}],"rejected":[{"option":"...","reason":"..."}],"next":"..."}'`
2. **变更 1 次 `save`**：仅明确改口时在同一 JSON 提交 `replace`/`revoke`/`rejected`/`progress`/`next`/`hold`；追问只答不改。
3. **恢复 `restore`**：若 Hook 未自动注入，先 `restore <文件>`。
4. **一步硬验收并结项 `close --cmd`**（严禁每条红线单独跑 `verify`！）：
   `close <文件> "已完成" --cmd "node --test"`（退出码 0 自动验收全部待验项并归档，后续 0 注入；不结项时用 `verify <文件> --all --cmd "<命令>"` 或 `R1,R2 --cmd`）。
