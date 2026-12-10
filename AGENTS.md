# AGENTS.md

skills 的站规与文档地图。在这里工作的 agent 与人都先看这一份。

## 这是什么

个人使用的 agent skills 集合，按 [Agent Skills](https://www.skills.sh/) 规范组织：每个技能一个目录，入口是 `skills/<name>/SKILL.md`。当前主技能是 `project-docs`（项目文档骨架的生成与体检）。

## 怎么跑

没有构建步骤，Node.js ≥ 18、零第三方依赖。改完 `project-docs` 脚本后跑：

```sh
node skills/project-docs/scripts/selftest.mjs
```

技能本身用 `npx skills add Adolsun/skills` 安装；命令与参数见 [`skills/project-docs/references/commands.md`](skills/project-docs/references/commands.md)。

## 文档地图

`docs/` 按作用类型分区。新文档先在下表找到归属；找不到合适的目录时，先讨论是否真的需要新增，而不是随手建一个。

| 目录 | 放什么 | 不该放 |
|---|---|---|
| `status/` | 现在到哪、还没做什么、有哪些待修缺陷 | 设计理由、操作步骤、历史记录 |
| `design/` | 为什么这样设计、放弃了什么 | 操作步骤、字段清单 |
| `deploy/` | 怎么发、怎么回滚、环境与参数 | 选型理由、用法说明 |
| `guide/` | 怎么用，按顺序走一遍 | 设计取舍、内部实现 |
| `reference/` | 字段、接口、配置、数据字典 | 教程叙事、决策历史 |
| `conventions/` | 命名、编码、提交、提示词等团队约定 | 一次性的具体方案 |
| `notes/` | 这次为什么这么改、踩了什么坑、复盘 | 当前生效的契约 |
| `archive/` | 已被取代但仍需追溯的文档 | 当前权威内容 |

完整清单见 [`docs/README.md`](docs/README.md)。根目录只放 `AGENTS.md`、`README.md`、`LICENSE`、`CONTRIBUTING*` 与构建/依赖清单，其余 Markdown 一律进 `docs/`。

## 规则

- 改动入口、依赖、运行命令、环境变量时，同一次提交内更新 `README.md` 的对应小节。
- 文档仓与代码仓分开时，跨仓改动两处都提交，并在提交信息里互相引用。
- 部署一律走 `docs/deploy/` 的流程，不在会话里手工拼命令上线。
- 不把凭据写进任何文档，只写变量名与位置。
- 文档写当前状态；待办与缺陷进 `docs/status/`，历史留在 git 与 `docs/notes/`。

## 环境与坑

（只记会反复踩、且不写在文档里每次都要重查的问题：工具链、路径、沙箱、端口。）

- 回归测试全部在系统临时目录建仓并清理，不碰当前仓库；
- Windows 下克隆超大仓库要先 `git -c core.longpaths=true`，否则 checkout 可能因路径过长失败。
