# skills

个人用的 agent skills 集合，按 [Agent Skills](https://www.skills.sh/) 规范组织：每个技能一个目录，入口是 `skills/<name>/SKILL.md`。新增技能直接放进来即可被 `npx skills add` 识别。

## 安装

```sh
# 只装其中一个
npx skills add Adolsun/skills --skill project-docs -g -y

# 装全部
npx skills add Adolsun/skills -g -y

# 更新 / 锁版本
npx skills update project-docs
npx skills add Adolsun/skills@v1.5.0 --skill project-docs -g -y
```

也可以手动克隆：

```sh
git clone https://github.com/Adolsun/skills ~/.agents/skills
```

装完确认 DSH / Claude Code 能看到：

```powershell
Test-Path ~\.agents\skills\project-docs   # True
```

## 包含的技能

| 技能 | 作用 |
|---|---|
| [`project-docs`](skills/project-docs/SKILL.md) | 给项目搭文档骨架：`AGENTS.md` + 类型化 `docs/` + 时间线；接手老项目时把散落文档与 `.workbuddy` 私有记忆归一 |

---

# project-docs

给项目搭一套能被任何 agent 读懂的文档骨架：根 `AGENTS.md`、`README.md`、`docs/` 按作用类型分区，外加一条从笔记 frontmatter 派生的时间线。用于三个时刻——**新项目从零建骨架**、**接手老项目把散落的文档归一**、**已有文档只是要重组或体检**。

A project-documentation scaffold for coding agents: one `AGENTS.md`, one `README.md`, a typed `docs/` tree, and a timeline derived from note frontmatter. It also lints relative links, refuses to overwrite hand-written indexes, and can adopt a repository's existing directory names through a small layout file.

## 用起来

```sh
cd ~/.agents/skills/project-docs        # 或任意技能目录
node scripts/project-docs.mjs check   <项目目录>                  # 只读体检
node scripts/project-docs.mjs scaffold <项目目录>                 # dry-run 看会建什么
node scripts/project-docs.mjs scaffold <项目目录> --apply
node scripts/project-docs.mjs index    <项目目录> --apply         # 刷新索引块与时间线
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

完整命令与参数见 [`references/commands.md`](skills/project-docs/references/commands.md)。

## 它建出什么

```
<项目>/
  AGENTS.md     站规 + 文档地图（≤ 120 行）
  README.md     30 秒上手，深度内容只链接
  .gitignore    内嵌仓库目录、构建产物、私有目录
  docs/
    README.md   索引（只在标记块内生成）
    .docs-layout.json  可选：角色改名、N/A、额外目录
    status/       当前状态、待办、缺陷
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

`docs/README.md` 只有 `project-docs:index` 标记块内由脚本生成；块外可以手写，没有标记的文件默认拒绝覆盖（`--force-index` 才接管）。

## 体检与布局

`check` 除结构与时间线外，还校验根目录、`docs/` 与各子目录 `README.md` 的相对链接和图片（外链、锚点、代码块、`docs/archive/`、`vendor`/`deps`/`_vendor` 等 vendored 树除外；模板占位符、`...` 省略号、漏写协议的裸域名、Rust 文档引用定义也不算坏链；`--links-all` 扫全部 Markdown）；`--strict` 把漂移、缺日期、坏链接、嵌套 workflow 升为 error。部署类校验（触发方式、`on.push.paths`、`docs/deploy/` 覆盖）只在已采纳骨架（有 `docs/deploy/`）或 `docs-repo`／`workspace` 时执行，手动/定时/release 触发的部署只报 `info`。已有 `README.rst`／`README.adoc` 等变体也算有 README，不会再建一个 `README.md`；`AGENTS.md` 里自带的 “Documentation” 一节按手写内容处理，`check` 报 `info`，`scaffold` 不覆盖它。要搬文件时用 `inventory` + `apply`：`apply` 会列出受影响的引用，`--apply` 时写 `docs/.migration-refs.json`，并生成 `.undo.ps1` 与 `.undo.sh`。计划在 dry-run 阶段就会拒绝目录、重复 `from`、缺 `to` 的 `copy`。它不修改链接，也不跑 git。

已有仓库不想改目录名时，写 `docs/.docs-layout.json`：

```json
{
  "version": 1,
  "roles": { "conventions": "knowledge-base" },
  "skip": ["deploy"],
  "extra": [{ "dir": "plans", "title": "路线图", "purpose": "当前进度、待办与缺陷", "not": "设计细节" }]
}
```

缺失时行为与默认骨架完全一致；`deploy`／`notes`／`archive` 不能改名（脚本按固定路径使用）。

不想用生成的目录表、而要在 `AGENTS.md` 里按文件写职责与「何时读」，在文档地图一节放 `<!-- project-docs:doc-map -->`：`check` 改为校验目录覆盖，`scaffold` 不再要求 `--force-section`。`skip` 里含 `notes` 时不生成时间线。

## 安全边界

- 所有写操作默认 dry-run，必须显式 `--apply`；
- **不执行任何 git 写命令**：`git init` / `add` / `commit` / `push` 只打印给你；
- 不删除源文件：迁移是"复制 → 校验字节 → 归档源"，记忆抽取的原文进 `docs/archive/`；
- 不覆盖手写内容：索引只写标记块，`AGENTS.md` 的文档地图要 `--force-section` 才重写；
- 不改 CI：`.github/workflows` 只读、只校验（例如非根目录的 workflow 永远不会触发、部署 workflow 缺 `paths`）；
- 文档里不写凭据，导入时对疑似密钥做遮盖。

## 根类型

`repo` / `docs-repo` / `workspace` / `repo-pending` / `scratch`。判定只看文件系统信号，所以"马上要建仓"这种意图要用 `--new-repo` 告诉它；素材目录被误判时用 `--scratch` 纠正。

## 要求

- Node.js ≥ 18，零第三方依赖；
- Windows / macOS / Linux 均可（迁移回滚脚本同时生成 `.undo.ps1` 与 `.undo.sh`）。

## 仓库结构

```
skills/project-docs/
  SKILL.md              技能入口（frontmatter + 何时用 + 铁律）
  references/           目录准入、部署校验、接手流程、命令参考
  scripts/project-docs.mjs      单入口，六个子命令
  scripts/selftest.mjs          回归测试，自动建临时仓库
  scripts/lib/          根类型、文档生成、时间线、链接校验、通用工具
```

## License

MIT
