---
name: project-docs
description: Use when a project or repository has no documentation layout yet (no AGENTS.md, no docs tree) and needs one scaffolded, or when taking over an existing project whose docs are scattered across the root and whose memory lives in a product-private directory. 初始化项目文档、搭建 AGENTS.md 与 docs 目录骨架、接手项目后整理文档、把 .workbuddy 等私有记忆提取进文档体系、检查文档结构是否漂移、校验工作区里多个子仓库的 CI 与部署文档是否对应。Creates AGENTS.md, README skeleton, docs/ taxonomy, .gitignore coverage for embedded repos; dry-run by default and never runs git write commands.
---

# project-docs

把项目的文档结构收敛成一套可被任何 agent 读懂的骨架：根 `AGENTS.md`（站规 + 文档地图）、`README.md`（30 秒上手）、`docs/` 按作用类型分区，以及为“工作区里挂着多个独立仓库”这种形态准备的 `.gitignore` 覆盖检查与跨仓 CI 校验。

## 什么时候用

只有两个时间点值得调用：

- **新建／刚 clone／刚 `git init`**：还没有 `AGENTS.md`、没有 `docs/`，先搭骨架；
- **接手已有项目**：已有零散文档、或有 `.workbuddy/memory/` 这类产品私有记忆，需要归整并抽取。

其余时候用 `check` 看一眼是否漂移就够了，不要每次会话都重跑 `scaffold`。

## 运行方式

脚本用 `node` 直接跑，不需要安装依赖，路径相对**技能目录**：

```sh
node <技能目录>/scripts/project-docs.mjs check <项目目录>
```

技能目录取决于安装方式——手动放的在 `~/.dsh/skills/project-docs`，用 `npx skills add` 装的通常在 `~/.agents/skills/project-docs`。

## 先读什么

| 任务 | 文件 |
|---|---|
| 目录准入规则、文档该放哪、判定启发式 | [references/taxonomy.md](references/taxonomy.md) |
| 部署文档写什么、跨仓 CI 校验哪些项 | [references/deploy.md](references/deploy.md) |
| 接手流程、迁移计划格式、undo、记忆抽取 | [references/adopt.md](references/adopt.md) |
| 命令清单与参数 | [references/commands.md](references/commands.md) |

## 铁律

1. **默认只读**。`scaffold`、`apply`、`extract`、`index` 全部 dry-run，写盘必须显式 `--apply`。
2. **不做任何 git 写操作**。`git init`、`remote add`、`add`、`commit`、`push` 只打印命令，由人执行。
3. **不删源文件**。迁移是“复制 → 校验字节 → 归档源”；记忆抽取的原文进 `docs/archive/`。
4. **不改 CI**。workflow 只读、只校验；本技能不生成也不改写任何 `.github/workflows/*.yml`。
5. **只描述当前状态**。文档写现在是什么，历史留在 git 与 `docs/notes/`。
6. **不存凭据**。部署文档只写变量名，不写值。

## 骨架长什么样

```
<根>/
  AGENTS.md     站规 + 文档地图 + （工作区）子项目表
  README.md     30 秒上手，深度内容只链接
  .gitignore    内嵌仓库目录、构建产物、产品私有目录
  docs/
    README.md   索引，由脚本生成，不手维护
    design/ deploy/ guide/ reference/ conventions/ notes/ archive/
    notes/timeline.md   时间线视图，由 index 生成
```

## 时间线

时间线是**视图**，不是第四个真源：事实写在各自的 note 里，`index` 从 frontmatter 派生 `docs/notes/timeline.md`，不手改。

`docs/notes/` 下每篇 note（`timeline.md`、`phases.md`、`README.md` 除外）顶部必须有：

```yaml
---
date: 2026-12-09            # 必填；跨天写 2026-11-01..2026-11-10；确实不知道写 unknown
phase: 2-接入               # 可选，阶段标识
---
```

阶段本身写 `docs/notes/phases.md`（手写、很短）：`## 1 · 骨架（2026-11-20 → 2026-12-01）` + 目标/产出/结束标志。

时间线只记**判断与结论**，代码怎么变归 `git log`，不要把提交流水抄进文档。`check` 会报缺 `date`、日期格式错、时间线与 note 不一致。

## 四种根

判定只看文件系统信号，所以“马上要建仓”这种会话里的意图必须显式传入：

| 类型 | 判定 | 说明 |
|---|---|---|
| `repo` | 根有 `.git` | 已建仓的单仓库 |
| `docs-repo` | 根有 `.git` + 直接子目录含 `.git` | 只放文档的仓，子仓库被 `.gitignore` 排除 |
| `workspace` | 无根 `.git`，但子目录含 `.git` | 文档仓还没建（`bpm` 这种），`scaffold` 会打印建仓命令 |
| `repo-pending` | 无 `.git`，但用户说了或根上有项目标记 | **即将建仓的新项目**：建 README 骨架、通用 `.gitignore`、打印 `git init` 命令 |
| `scratch` | 三者皆无 | 素材/临时目录：不建 README，AGENTS.md 用精简模板 |

会话里用户刚说「在这里初始化一个仓库 / 新建一个项目」时，即使还没有 `.git`，也要传 `--new-repo`；反过来，目录里恰好有 `package.json` 或 `Makefile` 但其实只是素材堆放处，传 `--scratch` 纠正。两个都不传时按标记文件自动判断。

目录不存在会直接退出（码 2），不会顺手把整条路径创建出来。合仓、submodule 等仓库拓扑改造不在本技能范围内，也不要顺手做。
