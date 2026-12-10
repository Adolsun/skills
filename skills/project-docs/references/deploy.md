# 部署文档与跨仓 CI 校验

## 一个硬事实

GitHub Actions **只识别仓库根目录的 `.github/workflows/`**。子目录里的 workflow 永远不会触发，也不会报错——这是“合并仓库后部署静默失效”的根因。

但这条事实有两类常见例外，不能一刀切报 error：

- **测试夹具与 vendored 代码**：`tests/fixtures/.github/workflows/`、`vendor/`、`deps/`、`third_party/` 里的 workflow 永远不该触发，扫描时直接跳过；
- **拆分包源**：monorepo 里 `packages/x/.github/workflows` 或 `src/Component/.github/workflows` 常在 `git split` 后成为独立包的根 workflow。这类目录只会聚合成**一条 warning**，`--strict` 才升为 error。

## 部署检查何时生效

部署类校验属于“已采纳文档骨架”的契约，只在下面两种情况下执行，避免对刚接触的仓库刷屏：

- 仓库类型是 `docs-repo` / `workspace`（文档仓 + 内嵌代码仓）；
- 仓库里已经有 `docs/deploy/`（通常意味着跑过 `scaffold`）。

普通仓库如果 `.github/workflows/` 里有 `release`/`deploy` 工作流但还没有 `docs/`，`check` 不会报部署文档缺失；`scaffold` 之后才出现。

## “部署类 workflow”的判定

名字以 `release`／`deploy`／`publish`／`ship`／`上线`／`发布` 开头，或名字里含 `deploy`／`publish`／`ship` 独立词。

明确**不算**部署：release-please、创建/删除发布分支、发布说明、post-release 提醒、营销同步。这些是发布自动化，不是“上线”。

## `docs/deploy/<target>.md` 必须写清

1. **触发条件**：哪个仓库、哪个 workflow 文件、哪个分支、`paths` 包含哪些路径；
2. **环境**：地址/域名、部署用户、目录、服务名（只写变量名与位置，不写凭据值）；
3. **步骤**：前置检查、构建命令、发布命令、需要人工确认的断点；
4. **验证**：怎么确认这次发布成功了；
5. **回滚**：回到上一版本的具体操作；
6. **常见故障**：见过的失败与处置。

缺“触发条件”会被判 warning，因为读者无法判断“我这次改动会不会发布”。

## 校验项

| 检查 | 级别 | 说明 |
|---|---|---|
| 非根目录存在 `.github/workflows/*.yml`（跳过测试夹具、vendor/deps、examples） | warning，`--strict` 下 error | 永不触发；拆分包源常见，聚合成一条 |
| 部署 workflow 没有任何触发方式（`push`／`workflow_dispatch`／`release`／`schedule` 等都没有） | warning | 多半是 `on:` 写错了 |
| 部署 workflow 靠手动／定时／release 触发，没有 push | info | 不随 push 自动部署，确认是预期即可 |
| 部署 workflow 走分支 push 但缺 `on.push.paths` | warning | 任何改动都会触发部署 |
| 部署 workflow 只由 tag push 触发 | 不查 paths | tags 不需要 paths 过滤 |
| `paths` 指向的目录在该子仓内不存在 | error | 过滤条件失效 |
| 子仓有部署 workflow 但 `docs/deploy/` 无对应文档 | warning | 超过 3 个时聚合成一条；部署链路无文档 |
| `docs/deploy/*.md` 未写明触发条件 | warning | 读者无法判断发布时机 |
| 内嵌子仓目录未被 `.gitignore` 覆盖 | error | 会把子仓内容拖进文档仓 |
| `check --tracked` 发现 `docs/` 与准入根文件之外的被跟踪文件 | error | 文档仓混入代码或产物 |

## 边界

本技能**只读** workflow、只报告。不生成、不改写、不提交任何 CI 文件；也不判断部署本身是否正确——那是 CI 与服务器的事。
