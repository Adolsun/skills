# 接手、迁移与记忆抽取

## 四步

```
inventory  →  docs/.migration-plan.json  →  apply --plan  →  extract
  （只读）        （人可改）                   （dry-run 默认）    （dry-run 默认）
```

### 1. inventory

扫三处：根目录文件、全部 `*.md`、各内嵌子仓的 `.workbuddy/memory/*.md` 与 `.github/workflows/*.yml`。输出 `{path, action, target, confidence, reason}`，其中 `action` 取：

| action | 含义 |
|---|---|
| `keep-root` | 留在根目录（README/AGENTS/LICENSE/CONTRIBUTING/配置） |
| `move:<dir>` | 搬进 `docs/<dir>/` |
| `archive` | 搬进 `docs/archive/` |
| `leave` | 不处理（二进制、数据、脚本、产物） |
| `extract` | 私有记忆，交给 `extract` 处理 |
| `needs-review` | 判不了，等人或 agent 定 |

### 2. 计划文件

`docs/.migration-plan.json`：

```json
[{ "from": "案件串联正确率-汇报.md", "to": "docs/design/案件串联正确率-汇报.md", "action": "move", "reason": "汇报材料含方案与口径" }]
```

`from` 相对根，`to` 相对根；同一 `to` 出现两次即拒绝整个计划。动作与 `to` 的对应关系：

| action | `to` | 含义 |
|---|---|---|
| `move` | 必填 | 复制到 `to`，源文件归档 |
| `copy` | 必填 | 复制到 `to`，源文件保留 |
| `archive` | 禁止 | 不复制，源文件直接归档 |

### 3. apply

- 校验：`from` 存在且是文件、`from` 不重复、`to` 不存在且不重复、路径不逃出根，动作与 `to` 按上表校验；
- 执行：复制 → 比对字节 → 源文件移入 `docs/archive/.migrated-<时间戳>/`（**不删除**）；
- 记录：`docs/.migration-log.jsonl` 每条一行；`docs/.undo.ps1` 与 `docs/.undo.sh` 是逆序还原脚本（先看一眼再执行）；
- 引用：计划里列出会受搬家影响的相对链接（引用方被搬、目标被搬，或两者都搬但相对路径变了；一起搬且相对路径不变的不报）；`--apply` 时写 `docs/.migration-refs.json`（`file:line`、旧引用、新相对路径，含空格/括号的新路径用 `<…>` 包起来）。**脚本不改链接**，改完用 `check` 复验；
- git 历史：`apply` 是复制 + 归档，不跑 git。要保留 `git log --follow` 就按计划里打印的 `git mv` 手工搬，二者择一；
- 拒绝条件：git 仓库工作区不干净（先提交或 `--allow-dirty`）；非 git 根必须 `--allow-dirty`；
- 失败：立即停止、保留现场、不自动回滚。

### 4. extract

来源：根与每个内嵌子仓的 `.workbuddy/memory/*.md`、`MEMORY.md`（`--from-children` 才扫子仓）。

处理：

1. 规范化（CRLF→LF、去掉 `<!-- RAW_JSON_START` 之后的机器数据）；
2. 遮盖疑似凭据（`sk-…`、`ghp_…`、`Bearer …`、`"apiKey": "…"`）；
3. 按内容 sha256 去重，状态写 `docs/.extract-state.json`；
4. 原文落 `docs/archive/workbuddy/<子仓或 root>/<原名>`；
5. 生成待整理清单 `docs/.extract-todo.md`：每个文件一行 + 占比 + 建议目标目录，供 agent 蒸馏。

蒸馏是 agent 的工作，按 `taxonomy.md` 归属：规则→`AGENTS.md`、方案→`design/`、步骤与触发→`deploy/`、口径→`reference/`、过程→`notes/`。整理完把 `.extract-todo.md` 清空或删除，`check` 会把非空 todo 报成 warning。

## 什么时候不迁移

- 项目刚建立、根目录只有一两个文件：直接 `scaffold`，别搞迁移；
- 文档总量 < 5 个 Markdown：手工搬比跑计划快；
- git 历史敏感（要保留 `git log --follow`）：先 `git mv` 再修正引用，不要让脚本复制。
