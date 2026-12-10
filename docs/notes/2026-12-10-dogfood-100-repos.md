---
date: 2026-12-10
phase: dogfood
---

# 用 100 个真实仓库 dogfood project-docs

## 结论

分 9 批（另外 3 个仓库做流程验证和修复后回归重跑）对 100 个真实 GitHub 仓库跑了 `check`（默认 / `--strict` / `--links-all`）、`inventory`、`scaffold`（dry-run、`--apply`、再跑一次验幂等）、`index --apply`，另用 3 个仓库跑了 `apply` 迁移、`extract` 记忆抽取、`docs-repo`/`workspace` 拓扑和无 `.git` 导出树。共确认 8 类真实缺陷：**1 类硬拒绝（scaffold 直接退出 2）、4 类误报刷屏、1 类 README 变体缺失、1 类路径解析 bug、1 类输出规模问题**，全部已修并补了回归用例。

修复后：`check` 在仓库未采纳骨架时的 error 179 → 140、warning 1141 → 828；`scaffold --apply` 之后再 `check` **error 41 → 0、退出码非 0 的仓库 5 → 0**；嵌套 workflow 报错 39 → 1；二进制/路径/JSON 崩溃与超时为 0。

## 语料与做法

- **100 个仓库、33 种语言**：46 个手工挑选（组织级大仓、monorepo、docs-only、awesome-list、dotfiles、游戏引擎、移动端、R 包、Jupyter、Solidity 等），54 个按语言检索出的低星活跃仓库（3–230 stars，中位数 8）。完整清单见 [dogfood 语料](../reference/dogfood-corpus.md)。
- 单仓浅克隆后跑完整命令序列，**跑完立即删除**：共克隆 2.2 GB，磁盘峰值始终只有几个仓库（约 <1 GB），没有靠扩容硬扛。
- 规模覆盖 0.07 MB–392 MB（中位 1.7 MB）；单仓端到端（克隆 + 10 条命令）中位 3.5 s，最慢 n8n 54 s（266 MB）。
- 所有结果落成 JSONL 再做聚合对比；harness 与原始数据留在 `D:\tmp\dogfood`（未放进仓库，避免把一次性数据当文档）。

## 指标对比（修复前 → 修复后，同一批 100 仓）

| 指标 | 修复前 | 修复后 |
|---|---|---|
| `check` error / warning | 179 / 1141 | 140 / 828 |
| `check`（scaffold 后）error / warning | 41 / 763 | **0** / 513 |
| scaffold 后 check 退出码非 0 的仓库 | 5 | **0** |
| `scaffold`/`index` 非 0 退出的仓库 | 2（tldraw、rails） | **0** |
| `missing-readme` | 5 | 0 |
| `nested-workflow` | 39 | 1 |
| `deploy-doc-missing` / `deploy-no-push` / `deploy-no-paths`（未采纳骨架时） | 111 / 74 / 26 | 0 / 0 / 0 |
| `root-markdown` | 141 | 64 |
| `doc-map-drift` | 2 | 0（改报 `info doc-map-handwritten`） |
| `broken-link` | 409 | 390 |
| 崩溃 / JSON 解析失败 / 超时 | 0 | 0 |
| 单仓 warning+error 合计 | 1320 | 968 |

## 发现与修复

### 1. `scaffold` 因 `AGENTS.md` 里同名小节整体拒绝执行（最严重）

tldraw 的 `AGENTS.md` 有 `## Documentation and examples`，Rails 有 `## Documentation`；它们被当成“文档地图”候选节，`scaffold` 判定不是本技能生成的格式后 **exit 2，docs/ 都不建**，后续 `index` 跟着失败。两个仓库都是健康仓库。

修复：自动定位到的手写小节按“手写文档说明”处理——`check` 报 `info doc-map-handwritten` 而不是 drift；`scaffold` 只在动作表里列一条 `skip`，照常建 `docs/`、不改 `AGENTS.md`。显式 `--section` 或 `--force-section` 时仍按原语义（接管/覆盖）。

### 2. 部署类检查对未采纳骨架的仓库刷屏，且把发布自动化当部署

111 条 `deploy-doc-missing`、74 条 `deploy-no-push`、26 条 `deploy-no-paths`，例如 n8n 33 条、next.js 8 条、spring-boot 9 条；且 `Create Release Branch`、`Delete Release Branch`、`Update release notes`、`Post-Release Automation` 都被当成“部署 workflow”。

修复：

- 部署校验只在**已采纳骨架**（`docs/deploy/` 存在）或是 `docs-repo`/`workspace` 时执行；
- `isDeployWorkflow` 改为“以 release/deploy/publish/ship/上线/发布开头”或“含 deploy/publish/ship 独立词”，排除 release 自动化；
- 手动/定时/release 触发的部署从 warning 降为 `info deploy-manual-trigger`（超过 3 个聚合成一条）；
- tag push 触发的 workflow 不要求 `on.push.paths`（paths 只过滤分支 push）；
- `deploy-doc-missing` 超过 3 个聚合成一条；根仓库目标名从“根仓库”改为仓库目录名，才能和 `docs/deploy/<repo>.md` 对上。

### 3. 嵌套 `.github/workflows` 把测试夹具、vendored 代码、拆分包当 error

39 条 error 集中在 3 个仓库：laravel 37 条（`src/Illuminate/*/.github`，是 `git split` 前的拆分包源）、redis 1 条（`deps/hiredis`，vendored）、git 1 条（`t/unit-tests/clar`，测试夹具）。

修复：扫描跳过 `vendor`/`deps`/`_vendor`/`third_party`/`test(s)`/`fixtures`/`examples` 等树；超过 3 处聚合成一条，默认 warning、`--strict` 才是 error，并在消息里说明拆分包场景。

### 4. `README.rst` / `README.adoc` 被当成“缺 README”，还会再建一个 `README.md`

django、celery、spring-boot、InvestigativeJournalism.jl 等 5 个仓库被报 `missing-readme`；`scaffold` 会新建 `README.md` 造成双 README。

修复：根 README 识别 `README`、`README.md/.rst/.adoc/.txt` 等变体；`check` 不再报缺 README，`scaffold` 不再新建。

### 5. 根目录常规文档被建议乱搬

141 条 `root-markdown` 覆盖 52 个仓库，且建议明显错误：`COPYING.md → docs/design/`、`INSTALL.md → docs/deploy/`、`CHANGES.md → docs/deploy/`、`README-zh.md`（翻译）也被当成多余文档。

修复：根目录准入名单扩到社区健康文件、发布元信息、翻译 README、agent 指令文件、CLA/trademark 等；`inventory` 的搬迁建议改为**文件名优先**（`BENCHMARKS.md` → `reference/`、`HOWTO.md` → `guide/`），文件名没线索才退回正文关键词。剩余 64 条基本是 openssl `NOTES-*`、airflow 社区文档这类确实该收敛的内容。

### 6. 链接校验的 5 类误报

- FastAPI 翻译模板里的 `ENGLISH_VERSION_URL` 占位符；
- tldraw skill 文档里表示“详见文档”的 `[x](...)`；
- free-programming-books 里漏写协议的 `youtube.com/...`；
- Next.js turbopack 的 rustdoc 引用定义 `[value-macro]: macro@crate::value`；
- vendored 树（redis `deps/`、airflow `_vendor/`、n8n 里的 typeorm）的 README。

修复：上述写法不再算坏链，vendored 树不扫；`broken-link` 409 → 390。剩下的基本是仓库自身的过期文档（airflow 指向构建产物、fastapi 过期翻译、black 的 `labels/*` 站点链接），属于真阳性，工具只报告不改。

### 7. `apply --plan` 相对路径按当前目录解析，文档示例实际会失败

文档写 `--plan docs/.migration-plan.json`，但代码按 cwd 解析；在技能目录下执行会找不到计划文件。修复：先按 cwd，找不到再按项目根解析，错误信息列出两个候选。

### 8. `--tracked` 的 `tracked-leak` 一条一个文件

文档仓里混入代码时会上千条 error。修复：超过 3 个聚合成一条（列出前 3 个和总数）。

### 9. `check` 在 `scaffold` 之后仍可能非 0

修复前有 5 个仓库 `scaffold --apply` 后 `check` 退出码仍是 1（error 级 nested/deploy-path 等）；修复后 100/100 都是 0，只留 warning/info。

### 10. 幂等性与边界（已验证，无缺陷）

- `scaffold --apply` 再跑一次：除“手写 `docs/README.md` 只重复 skip”这一设计行为外无改动；
- `index --apply` 重跑无变化；
- `apply` 重复执行会被计划校验拒绝（目标已存在），不会半执行；
- `extract` 用内容 hash 去重，二次抽取不产生 NEW；
- `docs-repo`/`workspace` 检测、`.gitignore` 覆盖、子项目节、无 `.git` 导出树判 `repo-pending`、`--scratch` 纠正都符合预期。

## 剩余噪声与已知边界

- **broken-link 390**：真阳性居多（airflow 234 条指向生成产物、fastapi 25 条过期翻译、n8n 27 条 vendored README）。不做自动改链接是铁律。
- **root-markdown 64**：多为 openssl `NOTES-*`、airflow 社区流程文档；是“建议收敛”的 warning，不阻塞。
- **deploy-doc-missing 43 / deploy-no-paths 15**：采纳骨架后仍需人补部署文档，工具只提示。
- **不支持把 `doc/`／`Documentation/` 直接当 docs 根**：pandoc、openssl、shellcheck、git、swift-package-manager 这类仓库会被要求新建 `docs/`。要支持需要给布局声明加 `docsRoot`，牵动所有固定路径，暂不做。
- **只校验 Markdown 链接**：HTML `<a href>`/`<img src>` 不查。
- **docs-site 生成器的相对链接**（如 black 的 `labels/*`）会按仓库相对路径报坏链，无法区分站点插件语义。
- 未覆盖：submodule（浅克隆不初始化）、LFS、worktree、符号链接仓库、>392 MB 的超大仓、非 UTF-8 文件。

## 回归与复现

- 回归套件 [selftest.mjs](../../skills/project-docs/scripts/selftest.mjs)：37/37 通过（新增 README 变体、根目录准入、手写文档节、嵌套 workflow、部署门控与触发解析、链接噪声、`--plan` 路径、tracked 聚合 9 组用例）。
- 真实仓库流程断言（`apply`/`extract`/`workspace`/`docs-repo`/导出树）75/75 通过。
- harness 与逐仓 JSONL 在 `D:\tmp\dogfood`：`tools/harvest.mjs`（分批、克隆、跑命令、删仓）、`tools/compare.mjs`（前后对比）、`tools/flows.mjs`（流程断言）。复现：

```sh
node D:\tmp\dogfood\tools\harvest.mjs D:\tmp\dogfood\batches\batch-01.json --apply
node D:\tmp\dogfood\tools\compare.mjs
node D:\tmp\dogfood\tools\flows.mjs
```
