# 命令清单

入口：`node <技能目录>/scripts/project-docs.mjs <command> <dir> [flags]`。所有写操作默认 dry-run。

`<技能目录>` 取决于安装方式：手动放的在 `~/.dsh/skills/project-docs`，用 `npx skills add` 装的通常在 `~/.agents/skills/project-docs`。下文为了简短写成 `scripts/project-docs.mjs`，实际执行时先 `cd` 到技能目录，或写绝对路径。

| 命令 | 作用 | 主要参数 |
|---|---|---|
| `check` | 结构、漂移、note 日期、时间线、相对链接、`.gitignore` 覆盖、跨仓 CI 校验 | `--strict`（漂移、缺日期、坏链接、嵌套 workflow 升为 error）、`--no-links`（跳过链接校验）、`--links-all`（扫全部 Markdown）、`--section "<标题>"`（多候选时指定）、`--tracked`（查被跟踪文件）、`--new-repo`／`--scratch`、`--json` |
| `scaffold` | 建目录、`AGENTS.md`、README 骨架、`.gitignore`、索引 | `--apply`、`--no-docs`（scratch 轻量）、`--section "<标题>"`、`--force-section`、`--force-index`、`--new-repo`／`--scratch`、`--json` |
| `inventory` | 盘点 + 分类候选 | `--new-repo`／`--scratch`、`--json` |
| `apply` | 执行迁移计划 | `--plan <file>`、`--apply`、`--allow-dirty`、`--json` |
| `extract` | 抽取私有记忆 | `--from-children`、`--apply`、`--min <n>`、`--json` |
| `index` | 重新生成 `docs/README.md` 的标记块与 `docs/notes/timeline.md` | `--apply`、`--force-index`、`--json` |

## 生成文件的边界

`docs/README.md` 只有 `<!-- project-docs:index:start -->` 与 `<!-- project-docs:index:end -->` 之间归脚本管，块外可以手写。没有标记的文件视为手写：`index` 跳过并以 note 报告，`scaffold` 列成 `skip`；确认要接管再加 `--force-index`。`docs/notes/timeline.md` 是纯生成视图，不要手改。

标题匹配会忽略编号（`## 1. 文档地图与按需取用` 也算文档地图），所以同时存在“文档地图”和“目录结构”两节时会报 `ambiguous-doc-map`；用 `--section "目录结构"` 指明要维护哪一节（按标题原文匹配，忽略编号与标点）。

`AGENTS.md` 的文档地图也可以手写：在那一节里写 `<!-- project-docs:doc-map -->`，`check` 改为「每个布局目录都出现」的覆盖校验，`scaffold` 跳过、不要求 `--force-section`；没有标记时仍逐字比较生成表。目录名请写成 `guide/`、`docs/guide` 或 `` `guide` ``，裸词（如表格里的 `| guide |`）不算覆盖。

成熟仓库的 `AGENTS.md` 里可能本来就有自己的 “Documentation”／“Docs” 一节（Rails、tldraw 都是），但内容不是本技能生成的表。这种节按**手写文档说明**处理：`check` 报 `info doc-map-handwritten`（不报 drift、不影响退出码），`scaffold` 只在表里列一条 `skip`，照常建 `docs/`、不碰 `AGENTS.md`；确认要接管时用 `--force-section`（或先 `--section` 指定那节再加 `--force-section`）。

## 链接校验的已知噪声源

默认只扫根 Markdown、`docs/` 与各子目录 `README.md`，并跳过隐藏目录、构建产物、内嵌仓库与 vendored 树（`vendor`、`_vendor`、`deps`、`third_party`、`external`、`bower_components`）。下列写法**不算坏链**：外链、锚点、绝对路径、`{{…}}`／`${…}`／`{…}` 模板、`ENGLISH_VERSION_URL` 这类全大写环境变量占位符、`...` 省略号、`youtube.com/...` 这类漏写协议的裸域名、以及 Rust 文档的 `[`T`]: crate::T` 引用定义。真正的坏链仍是 warning，`--strict` 下是 error。

## 嵌套 workflow 与部署检查的边界

- 非根目录的 `.github/workflows` 只在**测试夹具/vendored 树之外**出现时报告；超过 3 处聚合成一条，默认 warning，`--strict` 才是 error。monorepo 里做 `git split` 的包（`packages/x/.github`）属于预期场景。
- 部署校验只在仓库已采纳骨架（`docs/deploy/` 存在）或是 `docs-repo`／`workspace` 时执行；`deploy-no-push` 已改为 `info deploy-manual-trigger`（手动/定时/release 触发是正常策略），tag push 的 workflow 不要求 `paths`。

## 链接与迁移引用

`check` 默认检查根目录、`docs/` 与各子目录的 `README.md`（跳过外链、锚点、代码块、`docs/archive/`、隐藏目录与构建产物）：坏链是 warning，`--strict` 下是 error。`--links-all` 扩大到仓内全部 Markdown（仍跳过隐藏目录、构建产物与内嵌仓库）。`apply` 不修改链接，只列出**受搬家影响**的引用——引用方被搬、目标被搬，或两者都搬但相对位置变了；两边一起搬、相对路径不变的不报。`--apply` 时写 `docs/.migration-refs.json`（`file:line`、旧目标、新相对路径），同时打印保留 git 历史时可改用的 `git mv` 命令。

含空格或括号的新相对路径在 `应改为` 里用 `<…>` 包起来（如 `<new/a b.md>`），照抄即可用；比较仍按解码后的路径。`apply` 的计划校验会拒绝：`from` 不是文件、`from` 重复、`copy` 未指定 `to`、`to` 已存在或越界——dry-run 阶段就会打回，不会半执行。

`--plan` 的相对路径先按当前目录解析，找不到再按项目根解析，所以 `--plan docs/.migration-plan.json` 在技能目录下也能用（该文件通常在项目里）。`--apply` 前会检查 git 工作区：有未提交改动要加 `--allow-dirty`，没有 git 也要显式加。

## 布局声明

`docs/.docs-layout.json`（或根目录同名文件）声明本仓偏差，缺失时与默认骨架一致：

```json
{
  "version": 1,
  "roles": { "conventions": "knowledge-base" },
  "skip": ["deploy"],
  "extra": [{ "dir": "plans", "title": "路线图", "purpose": "当前进度与待办", "not": "设计细节" }]
}
```

`roles` 不能改名 `deploy`／`notes`／`archive`（脚本按固定路径使用）；不需要就 `skip`。`extra` 会进文档地图与索引。

`skip` 含 `notes` 时，`scaffold`／`index` 不建 `docs/notes/`、不写时间线；若目录里已有 `docs/notes/timeline.md`，`check` 报 `timeline-orphaned`。布局声明无效时 `check` 只报布局错误（不再级联缺目录/漂移），`scaffold`／`index` 直接拒绝执行，避免按默认骨架误建目录。

## 自测

改完脚本跑一遍回归夹具（自动建临时仓库，不碰当前目录）：

```sh
node scripts/selftest.mjs
```

## 退出码

`0` 无问题；`1` 有 error 或执行失败；`2` 用法错误（目录不存在、开关冲突、计划文件缺失或为空）。

## 根类型与两个开关

`repo` / `docs-repo` / `workspace` / `repo-pending` / `scratch`。空目录默认 `scratch`，因为文件系统看不出“即将建仓”这个意图：

- 会话里用户说“初始化仓库 / 新建项目” → 传 `--new-repo`，按 `repo-pending` 处理（建 README、通用 `.gitignore`、打印 `git init`）；
- 目录里恰好有 `package.json`、`Makefile`、`Dockerfile` 等标记 → 自动判 `repo-pending`，不是的话传 `--scratch`；
- 两个开关同时给 → 退出码 2。

## 典型流程

```sh
# 新项目
node scripts/project-docs.mjs check   D:\projects\新项目      # 先看缺什么
node scripts/project-docs.mjs scaffold D:\projects\新项目     # dry-run 看计划
node scripts/project-docs.mjs scaffold D:\projects\新项目 --apply

# 接手
node scripts/project-docs.mjs inventory D:\projects\旧项目 --json
# 人工/agent 据此写 docs/.migration-plan.json
node scripts/project-docs.mjs apply D:\projects\旧项目 --plan docs/.migration-plan.json
node scripts/project-docs.mjs apply D:\projects\旧项目 --plan docs/.migration-plan.json --apply
node scripts/project-docs.mjs extract D:\projects\旧项目 --from-children
node scripts/project-docs.mjs extract D:\projects\旧项目 --from-children --apply
# agent 按 docs/.extract-todo.md 蒸馏，完成后
node scripts/project-docs.mjs index D:\projects\旧项目 --apply
node scripts/project-docs.mjs check D:\projects\旧项目 --tracked
```

## 环境

Node ≥ 18，无第三方依赖。Windows 下用 `node` 直接调用即可；路径含中文与空格都能处理。
