# 命令清单

入口：`node <技能目录>/scripts/project-docs.mjs <command> <dir> [flags]`。所有写操作默认 dry-run。

`<技能目录>` 取决于安装方式：手动放的在 `~/.dsh/skills/project-docs`，用 `npx skills add` 装的通常在 `~/.agents/skills/project-docs`。下文为了简短写成 `scripts/project-docs.mjs`，实际执行时先 `cd` 到技能目录，或写绝对路径。

| 命令 | 作用 | 主要参数 |
|---|---|---|
| `check` | 结构、漂移、note 日期、时间线、`.gitignore` 覆盖、跨仓 CI 校验 | `--strict`（漂移与缺日期升为 error）、`--tracked`（查被跟踪文件）、`--new-repo`／`--scratch`、`--json` |
| `scaffold` | 建目录、`AGENTS.md`、README 骨架、`.gitignore`、索引 | `--apply`、`--no-docs`（scratch 轻量）、`--section "<标题>"`、`--force-section`、`--new-repo`／`--scratch`、`--json` |
| `inventory` | 盘点 + 分类候选 | `--new-repo`／`--scratch`、`--json` |
| `apply` | 执行迁移计划 | `--plan <file>`、`--apply`、`--allow-dirty`、`--json` |
| `extract` | 抽取私有记忆 | `--from-children`、`--apply`、`--min <n>`、`--json` |
| `index` | 重新生成 `docs/README.md` 与 `docs/notes/timeline.md` | `--apply`、`--json` |

## 退出码

`0` 无问题；`1` 有 error 或执行失败；`2` 用法错误（目录不存在、开关冲突、计划不合法）。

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
