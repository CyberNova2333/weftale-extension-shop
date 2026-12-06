# 阶段 0 浏览器收尾与阶段 1 控制面／CLI 实施记录

日期：2026-12-06（北京时间）。

## 当前结论

1. **阶段 0（扩展商店 P2 双页面浏览器验收）已完成**：在隔离临时资料目录的真实无头 Microsoft Edge 中，通过真实用户手势点击打开双顶层窗口并发执行 IndexedDB CAS，**7 / 7 项全部通过**（`status: "passed"`、`databaseDeleted: true`），已补齐记入 [P2 实施与验收记录](p2-implementation-report.md#2026-12-06-补充验收)。隔壁 `weftale` 主仓的 Linux WebKitGTK 原生契约仍待主仓环境补齐，不替代记账。
2. **阶段 1（`weftale-shop` 统一 CLI、仓库治理骨架、控制面流水线工具与 GitHub Actions 工作流）已在本机落地并完成离线及模拟端到端测试**：`npm test` **151 项通过、0 失败、0 跳过**（覆盖原有 141 项及本批新增的 ZIP/包取证、CLI 子进程、PR 检查与发布模拟端到端 10 组综合用例）；TypeScript 编译期契约检查通过；4 份工作流 YAML 语法与固定 SHA 核验通过。
3. **本轮未完成项与真实边界**：本批**未初始化本地 Git 仓、未推送远端、未在真实 GitHub Actions / GitHub Pages 运行环境部署或实网探活**；尚未开始阶段 2（`site/` Astro 5 中英双语商店前端）与阶段 3（`weftale` 宿主接入与安装事务）；本批未改动隔壁 `weftale` 仓库任何文件，也未改动既有 P1 协议内核与 P2 状态层核心代码。

## 交付清单

### 阶段 0 浏览器实测脚本
- [`scripts/run-state-browser-verify.mjs`](../scripts/run-state-browser-verify.mjs)：零第三方依赖（Node 26 原生 `WebSocket` + `fetch` 经 CDP 控制隔离临时资料目录的 Edge），拉起 [`scripts/state-browser-server.mjs`](../scripts/state-browser-server.mjs) 后通过真实鼠标点击触发双窗口 IndexedDB CAS 验收并自动清理临时目录与进程。

### 阶段 1 `weftale-shop` CLI 工具链（`src/cli/`）
- [`src/cli/crypto.mjs`](../src/cli/crypto.mjs)：基于 Node 26 原生 `node:crypto`，严格限制仅允许 `ml-dsa-65` 与 `slh-dsa-sha2-192s`（拒绝 RSA、独立 ECC 与新 Ed25519）；实现 SPKI DER 原始公钥编解码、`WEFTALE_SHOP_KEY_PASSPHRASE` 口令加密 PKCS#8 PEM 落盘、仓库目录外私钥路径强制校验、209 字节校准向量与算法签验自检、协议域分离签名、`nodeVerifyFallback` 兼容验签器及 Weftale 包内 `signature.json` 签验。
- [`src/cli/zip.mjs`](../src/cli/zip.mjs)：零外部依赖有界 ZIP 读写器（仅支持 STORE 与 DEFLATE），拦截 `SharedArrayBuffer`、压缩炸弹（比例 > 50:1 及解压实际流超标）、ZIP64、分卷、加密、Unix 符号链接、路径穿越、Windows 保留名、重名与大小写碰撞，并实现 `assets/sui/` 大小写无关拦截。
- [`src/cli/pack-inspect.mjs`](../src/cli/pack-inspect.mjs)：对 Weftale 四档单元（`datapack`/`resourcepack`/`plugin`/`mod`）及非嵌套 `bundle` 执行与主框架同口径的 `pack.json`、`signature.json`、逐文件哈希、`archiveHash`、写入投影及浏览器禁用导入（`node:`/`@tauri-apps/`/远程 `import`）和动态语法扫描。
- [`src/cli/weftale-shop.mjs`](../src/cli/weftale-shop.mjs) 与 [`package.json`](../package.json)：提供 `keygen`、`inspect-zip`、`propose`、`yank`、`verify`（含 `--self-test` 与显式 `--allow-node-pq`）、`root init` 与 `root rotate`（含 `--dry-run` 与 `--recovery-revocations`）。

### 仓库治理骨架与控制面工具（`policy/`、`tools/pipeline/`、`.github/`）
- 治理与策略：[`policy/admission/limits.json`](../policy/admission/limits.json)、[`policy/taxonomy/categories.json`](../policy/taxonomy/categories.json)、[`policy/owners/README.md`](../policy/owners/README.md)、[`policy/recipes/README.md`](../policy/recipes/README.md)、[`submissions/README.md`](../submissions/README.md)、[`security/revocations/README.md`](../security/revocations/README.md)、[`trust/roots/README.md`](../trust/roots/README.md) 与 [`.github/CODEOWNERS`](../.github/CODEOWNERS)（仓库不含任何私钥或占位假包）。
- [`tools/pipeline/release-naming.mjs`](../tools/pipeline/release-naming.mjs)：实现 `ext-<id>-release`（禁 `.lock`、≤140 字符）、`<sha256hex>.zip`（68 字节）、`ledger-YYYY-MM[-pN]` 及 900/1000 资产配额预警与熔断。
- [`tools/pipeline/pr-validate.mjs`](../tools/pipeline/pr-validate.mjs)：提单路径与命名空间归属校验、GitHub 数字主体与公钥核验、保留前缀及 `weftale` 16 个根插件 RPM ID 拦截、防 DNS 绕过与重定向逐跳校验的预构建抓取、ZIP 匹配比对及转义预览摘要。
- [`tools/pipeline/catalog-builder.mjs`](../tools/pipeline/catalog-builder.mjs)：增量组装规范 JCS `/v1/` 目录树、分片、绑定对象与签名头，提供三方水位对账与全量不可变只增保留门禁（`verifyPreservationGate`），以及跳过前端重建的紧急吊销快速路径（`buildFastRevocation`）。
- [`tools/pipeline/github-release.mjs`](../tools/pipeline/github-release.mjs)：单插件 Release 幂等只增上传与强制读回核验（同摘要跳过、异文 `ASSET_CONFLICT` 拒绝）、月度账本自动分片上传。
- [`tools/pipeline/probe-live.mjs`](../tools/pipeline/probe-live.mjs)：无预检简单 `GET` 探活、强制检查 `Access-Control-Allow-Origin: *`、签名完整性及吊销列表剩余寿命（防范 60 天 cron 停用）。
- [`tools/pipeline/ci-stage.mjs`](../tools/pipeline/ci-stage.mjs) 与 4 个工作流：[`pr-check.yml`](../.github/workflows/pr-check.yml)、[`release-pages.yml`](../.github/workflows/release-pages.yml)、[`revoke-fast.yml`](../.github/workflows/revoke-fast.yml)、[`renew-metadata.yml`](../.github/workflows/renew-metadata.yml)（全量固定 40 位 SHA Action、分离三个 Protected Environments、单并发组 `weftale-shop-pages-deploy`、零 `pull_request_target`）。

## 实际验证

| 检查项 | 实测结果 | 覆盖范围与测试边界 |
| --- | --- | --- |
| `node scripts/run-state-browser-verify.mjs` | **7 / 7 通过**（真实无头 Edge `HeadlessChrome/158.0.0.0 Edg/158.0.0.0`） | 真实浏览器双顶层窗口并发 IndexedDB CAS、互斥、突变与损坏状态保护 |
| `npm test`（`node --test test/*.test.mjs`） | **151 通过，0 失败，0 跳过**（7 suites，耗时约 18.3 秒） | 既有 141 项协议/状态测试 + 新增 `zip-inspect`、`cli-shop`、`pipeline`（GitHub API 与 HTTP Pages 端采用受控模拟替身；CLI 子进程与密码原语为真实执行） |
| `tsc --ignoreConfig --strict --noEmit ...` | **通过（退出码 0，0 诊断）** | `spec/contract-cases.ts` 与 `spec/api-cases.mts` 编译期契约 |
| `npm run shop -- verify --self-test` | **通过** | 209 字节标准校准向量 SHA-256 与临时 `ml-dsa-65` / `slh-dsa-sha2-192s` 签验正反例 |
| 工作流 YAML 与 SHA 校验 | **4 / 4 合法**，未固定 SHA 为 0，无 `pull_request_target` | 静态 YAML 解析与语法检查，尚未在 GitHub Actions 云端跑通真实触发 |

## 后续步骤

按 [GitHub Pages 架构设计](github-pages-architecture.md) 与 [实施登记](implementation-plan.md) 继续推进：
1. 由人类审阅后初始化本地 Git 仓、配置线上仓库的三个 Protected Environments 与 Ruleset 保护；
2. 实施阶段 2：在 `site/` 落地 **Astro 5 中英双语静态商店前端**、Web Worker 渐进搜索与客户端实时验签；
3. 实施阶段 3：遵循主框架本机私有设计文稿先行登记规则，接入 `weftale` 宿主独立信任源 RPC、Native 存储/直装与安装图事务。
