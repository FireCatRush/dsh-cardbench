# AGENTS.md · 在本项目里工作的规则

> 给任何接手本项目的 AI 会话。**先读完本文件再动手。** 人类可读的产品说明见 `README.md`。
> 仓库根 = **可安装的插件包**；开发资料全部在 `.dev_content/`（不进发布包）。

## 0. 开工前必读（按顺序，5 分钟）

1. `README.md` — 产品是什么、怎么装
2. `.dev_content/README.md` — 开发工作区索引、源码布局、常用命令（本地目录，当前不入库）
3. `.dev_content/docs/04-log.md` — **只看最新一条**，了解上次停在哪
4. `.dev_content/docs/05-pitfalls.md` — **动手前逐条过一遍**，这些坑都是真实踩过的
5. 只有需要改架构时才读 `.dev_content/docs/03-plan.md`；查 DSH API 结论看 `.dev_content/research/`

## 1. 硬规则

| 规则 | 原因 |
|---|---|
| 写任何文件用 **UTF-8 无 BOM** | PowerShell `Set-Content` 会写 GBK 或加 BOM，能把项目弄坏（见坑 P06/P07/P16） |
| 客户端插件 **factory 必须 `return { inject, apply }`** | 用 `module.exports` 会抛 ReferenceError 且被静默吞掉（见坑 P01） |
| 每个 UI 座位（slot）**单独注册、单独 try/catch** | 塞进同一个 `ctx.effect` 会让一个失败带走全部（见坑 P02） |
| Host **零外部依赖**，客户端只 `require('react')` | link 安装的包目录没有 `node_modules`；Harness Client 包明令禁止（P13/官方 practices） |
| 不要碰 `C:\Users\chenmx\.dsh\profiles\desktop` | v0 验收前只允许在隔离 DSH_HOME 里实验 |
| 不要碰 `E:\workspace\dsh-dev\dsh-cardbench\.dev_content\local-home`（除非起实例） | 那是隔离实例的 profile 与数据 |
| 改动前先 `git status`；提交前跑 `npm run check` | `main` 必须始终保持可验证 |
| `.dev_content/` **整个目录当前不入库**（MVP 验证阶段） | 里面有研究、需求、日志、验证脚本和隔离实例（`local-home/`）；等有正式测试再决定怎么纳入 |
| 产品源码只写 `src/`；仓库根只放清单（`package.json`）、`README.md`、`AGENTS.md`、`scripts/check.mjs` | 仓库干净、发布包可预测 |

## 2. 验证方式（不要只靠“看起来对”）

1. **仓库自检**：`npm run check`（UTF-8/BOM、JS 语法、JSON、Markdown 链接）
2. **客户端契约**：`node .dev_content/scripts/client-smoke.mjs`（factory 返回值、两台座位、双语字典）
3. **端到端**：`node .dev_content/scripts/verify-v0.mjs <baseUrl> <launchToken>`（鉴权、CRUD、并发、错误码）
4. **GUI**：起隔离实例，人类点一次；无法自动化的部分要在日志里如实写明「未验证」
5. 任何「通过」都要能指到证据（文件行号 / 命令输出 / 日志），**不要写“应该可以”**

## 3. 工作方式

- 一次只推进一个竖切，做完在 `.dev_content/docs/04-log.md` 顶部加一条（日期 / 做了什么 / 结论 / 证据 / 下一步）
- 每完成一个可验证的小步就 commit（`<type>: <summary>`），里程碑结束打 tag；不要把一周的改动攒成一次提交
- 分支从 `main` 切：`feat/<topic>`、`fix/<topic>`、`docs/<topic>`；合回前 `git status` 必须干净、`npm run check` 必须过
- 新踩的坑立刻进 `.dev_content/docs/05-pitfalls.md`，固定六段：**踩到时的场景 → 现象 → 排查过程（哪些没用 / 哪些有用）→ 根因 → 最终结果（解决 / 妥协 / 废弃）→ 规则**
- 「结果」必须三选一并写代价：**解决**（根因消除）/ **妥协**（有硬限制，改用替代方案）/ **废弃**（放弃这条路，换别的）
- 需求变更先进 `.dev_content/docs/02-requirements.md`，不要直接改代码
- 架构决策变更先进 `.dev_content/docs/03-plan.md` 的 ADR，写清「原来怎么想 / 为什么改 / 证据」
- 口头结论不算数：结论要落在上面这些文件里，否则新会话接不上

## 4. 项目边界

- **只做** DSH 插件（Host 半 + Client 半），不另起服务、不嵌 iframe、不引第三方 UI 库
- **复用宿主**：模型用 `ctx.llm`、会话用原生 session、定时用 `ctx.schedule`、后台用 `ctx.jobs`
- **不做**：自己实现对话树引擎、自己写 cron、自己存凭据
- 交付形态：Host 可读源码 + Client 单文件可读 bundle，`engines.dsh` 精确声明
- M1 的 `spike/` 已于 2026-11-27 删除；可核实的结论都在 `.dev_content/docs/05-pitfalls.md` 与 `research/`，从 asar 重抽源码用 `.dev_content/scripts/research/extract.mjs`
