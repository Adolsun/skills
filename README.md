# project-docs

给项目搭一套能被任何 agent 读懂的文档骨架：根 `AGENTS.md`、`README.md`、`docs/` 按作用类型分区，外加一条从笔记 frontmatter 派生的时间线。用于两个时刻——**新项目从零建骨架**、**接手老项目把散落的文档归一**。

A project-documentation scaffold for coding agents: one `AGENTS.md`, one `README.md`, a typed `docs/` tree, and a timeline derived from note frontmatter. Scaffold a new project, or normalize an existing one whose docs are scattered and whose memory lives in a product-private directory (e.g. WorkBuddy's `.workbuddy/memory/`).

## 安装

```sh
# 从 GitHub 安装（推荐）
npx skills add Adolsun/project-docs -g -y

# 手动安装
git clone https://github.com/Adolsun/project-docs ~/.agents/skills/project-docs
```

装完确认 DSH / Claude Code 能看到它：

```powershell
Test-Path ~\.agents\skills\project-docs   # True
```

也可以用 `--skill project-docs` 装到指定 agent，或 `npx skills update project-docs` 更新。

## 用起来

```sh
cd ~/.agents/skills/project-docs        # 或任意技能目录
node scripts/project-docs.mjs check   <项目目录>                  # 只读体检
node scripts/project-docs.mjs scaffold <项目目录>                 # dry-run 看会建什么
node scripts/project-docs.mjs scaffold <项目目录> --apply
```

新项目还没有 `.git` 时，明确告诉它这是要建仓的项目，否则会被判成素材目录：

```sh
node scripts/project-docs.mjs scaffold <项目目录> --new-repo --apply
```

接手老项目：

```sh
node scripts/project-docs.mjs inventory <项目目录> --json        # 盘点 + 分类候选
# 据此写 docs/.migration-plan.json
node scripts/project-docs.mjs apply  <项目目录> --plan docs/.migration-plan.json --apply
node scripts/project-docs.mjs extract <项目目录> --from-children --apply
node scripts/project-docs.mjs index  <项目目录> --apply
```

完整命令与参数见 [`references/commands.md`](references/commands.md)。

## 它建出什么

```
<项目>/
  AGENTS.md     站规 + 文档地图（≤ 120 行）
  README.md     30 秒上手，深度内容只链接
  .gitignore    内嵌仓库目录、构建产物、私有目录
  docs/
    README.md   索引（生成）
    design/       为什么这样设计
    deploy/       怎么发、怎么回滚、触发条件
    guide/        怎么用
    reference/    字段、接口、配置
    conventions/  约定
    notes/        过程与复盘（每篇带 date frontmatter）
    archive/      过期文档，保留历史
    notes/timeline.md   时间线视图（生成）
```

时间线是**视图**，不是第四个真源：事实写在 note 里，`index` 从 `date:` / `phase:` 派生时间线，不手改。

## 安全边界

- 所有写操作默认 dry-run，必须显式 `--apply`；
- **不执行任何 git 写命令**：`git init` / `add` / `commit` / `push` 只打印给你；
- 不删除源文件：迁移是"复制 → 校验字节 → 归档源"，记忆抽取的原文进 `docs/archive/`；
- 不改 CI：`.github/workflows` 只读、只校验（例如非根目录的 workflow 永远不会触发、部署 workflow 缺 `paths`）；
- 文档里不写凭据，导入时对疑似密钥做遮盖。

## 根类型

`repo` / `docs-repo` / `workspace` / `repo-pending` / `scratch`。判定只看文件系统信号，所以"马上要建仓"这种意图要用 `--new-repo` 告诉它；素材目录被误判时用 `--scratch` 纠正。

## 要求

- Node.js ≥ 18，零第三方依赖；
- Windows / macOS / Linux 均可（脚本按平台无关写法，迁移回滚脚本生成 `.undo.ps1`）。

## 目录

```
SKILL.md              技能入口（frontmatter + 何时用 + 铁律）
references/           目录准入、部署校验、接手流程、命令参考
scripts/project-docs.mjs      单入口，六个子命令
scripts/lib/          根类型、文档生成、时间线、通用工具
```

## License

MIT
