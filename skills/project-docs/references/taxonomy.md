# 目录准入规则

## 一个事实一个家

| 位置 | 判断问题 | 不该放 |
|---|---|---|
| `AGENTS.md` | 每次会话都必须知道的一两句规则？ | 故事、示例、步骤、能从别处链接来的内容 |
| `README.md` | 新人在 30 秒内判断“这是什么、怎么跑”？ | 深度设计、完整字段表、部署手册 |
| `docs/status/` | 现在到哪、还没做什么、有哪些待修缺陷？ | 设计理由、操作步骤、历史记录 |
| `docs/design/` | 为什么这样设计，放弃了什么？ | 操作步骤、字段清单、运行记录 |
| `docs/deploy/` | 怎么发、怎么回滚、需要哪些环境与参数？ | 选型理由、用法说明 |
| `docs/guide/` | 怎么用，按什么顺序走一遍？ | 设计取舍、内部实现 |
| `docs/reference/` | 字段、接口、配置项、数据字典长什么样？ | 教程叙事、决策历史 |
| `docs/conventions/` | 命名、编码、提交、提示词等团队约定？ | 一次性的具体方案 |
| `docs/notes/` | 这次为什么这么改、踩了什么坑、复盘？**每篇必须带 `date` frontmatter** | 当前生效的契约（那是 design/reference） |
| `docs/archive/` | 已被取代但仍需追溯的文档？ | 当前权威内容 |

`status/` 里三份就够：`plan.md`（当前阶段与排期）、`todo.md`（`- [ ]` 待办）、`defects.md`（待修/不修/已修）。它们会变，所以不要写进 `design/` 或 `notes/`。

## 布局声明与扩展目录

八格是默认值，不是唯一答案。已有仓库的目录名不同、或确实不做某一类时，写 `docs/.docs-layout.json`，不要为了过 `check` 重排 `docs/`：

```json
{
  "version": 1,
  "roles": { "conventions": "knowledge-base" },
  "skip": ["deploy", "reference"],
  "extra": [
    { "dir": "plans", "title": "路线图", "purpose": "当前进度、待办与缺陷", "not": "设计细节" },
    { "dir": "history", "title": "历史", "purpose": "阶段设计与验收快照（冻结）", "not": "当前权威内容" }
  ]
}
```

- `roles` 只改目录名；`deploy`／`notes`／`archive` 被脚本按固定路径使用，不能改名，不需要就 `skip`。
- `extra` 里的目录会出现在 AGENTS.md 文档地图和 `docs/README.md` 索引里，`check` 也会要求它存在。
- 阶段/里程碑快照（`phaseN-*.md`、`milestone-*`）不是设计文档：需要长期保留就声明 `history/` 这类 extra，用完即弃就进 `archive/`。
- 不想用生成的目录表、而要按文件写职责与“何时读”，在 AGENTS.md 文档地图节里放 `<!-- project-docs:doc-map -->`，`check` 就改查目录覆盖而不是逐字比对。
- `skip: ["notes"]` 表示不用笔记体系，时间线一并停用。

## 时间线

`docs/notes/timeline.md` 由 `index` 从 note 的 frontmatter 生成，不手改；按 `date` 倒序，`unknown` 与缺日期的沉底。`docs/notes/phases.md` 是手写的阶段划分，可以不带 `date`。

- `date: 2026-12-09`、跨天 `date: 2026-11-01..2026-11-10`、确定不了 `date: unknown`；别的写法 `check` 会报格式错。
- `phase: 2-接入` 可选，会出现在时间线每条后面。
- 时间线只记判断与结论；代码怎么变归 `git log`，不抄进文档。

`docs/README.md` 的条目摘要优先认两个 frontmatter 键，比正文首句准：

```yaml
purpose: 环境没配好时先读这份
read_when: 第一次上手 / 换机器
```

## 判定启发式

`inventory` 只看“文件名 + 正文前 4000 字”，给候选和置信度，**最终由 agent 复核**。

- 文件名或标题命中 ≥2 个关键词 → 置信度 0.8；命中 1 个 → 0.6；
- `phase2-*`、`stage-*`、`milestone-*`、`2026-11-20-*` 这类文件名直接标 `needs-review`，不要因为正文出现“设计”就判成 `design`；
- 从根目录搬入 `docs/` 的候选，若只剩搬迁价值（例如一次性汇报）→ 建议 `archive` 而非 `design`；
- 二进制、数据、图片、脚本一律 `leave`，不搬；
- 判断不了就标 `needs-review`，不要猜。

## 根目录准入

只有这些能留在根：

- `AGENTS.md`、`CLAUDE.md` 等 agent 指令文件；
- `README.md` **以及 `README.rst`／`README.adoc`／`README.txt`／无扩展名 `README`**——Python、Ruby、JVM 仓库常用这些；`check` 视为已有 README，`scaffold` 不再另建 `README.md`；
- 翻译版根 README：`README-zh.md`、`README.zh-CN.md`、`README_ja.md`；
- 社区健康文件：`LICENSE`、`CONTRIBUTING*`、`CODE_OF_CONDUCT`／`CODE-OF-CONDUCT`、`SECURITY`、`SUPPORT`、`GOVERNANCE`、`AUTHORS`、`CONTRIBUTORS`、`MAINTAINERS`、`NOTICE`、`COPYING`、`ACKNOWLEDGEMENTS`；
- 发布元信息：`CHANGELOG`／`CHANGES`／`NEWS`／`HISTORY`／`RELEASES`／`INSTALL`／`UPGRADING`／`FAQ`；
- `.gitignore`、构建与依赖清单（`package.json`、`pyproject.toml`、`pom.xml`、`Makefile`、`Dockerfile` 等）。

其它 Markdown 一律要有 `docs/` 归属。`check` 只对其中的“真文档”报 `root-markdown`；`inventory` 给搬迁建议时先看文件名（`BENCHMARKS.md` → `docs/reference/`、`HOWTO.md` → `docs/guide/`），文件名没有线索才退回正文关键词，避免把 `COPYING.md` 判成 `docs/design/`。

## 迁移禁忌

- 不搬 `.git`、`node_modules`、`dist`、`build`、`vendor`；
- 不搬 `.workbuddy/blobs`、`.workbuddy/tmp`、会话记录、日志；
- 单文件超过 1 MB 的 Markdown 先提示人工确认；
- 跨仓库不搬：只处理当前根内的文件，子仓库内容只在 `extract` 时读它的私有记忆。
