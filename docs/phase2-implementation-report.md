# 阶段 2 实施与验收记录（Astro 7 中英双语静态商店前端）

> **日期**：2026-12-06  
> **状态**：**阶段 2 静态前端、前端控制面集成、自动化单元测试与无头 Microsoft Edge 端到端实测已完成**（未初始化本地 Git / 未推送远端 / 未实网部署 GitHub Pages / 未修改隔壁 [`weftale`](../../weftale/README.md) 仓库或既有 P1/P2 核心）。

---

## 1. 版本选型与边界对齐说明

1. **Astro 版本务实对齐（`astro@7.4.14`）**：最初设计文稿参考目录说明写作 “Astro 5”，实施排查确认同工作区参照项目 `cybernova-homepage` 实际使用 `astro@^7.4.10`，且 Node **26.14.0** 下 Astro 7（`7.4.14`，要求 `node >=22.23.4`）原生稳定支持 Vite 8 与 ESM；因此 `site/` 锁定 **`astro@7.4.14`**（仅安装于独立子包 [`site/package.json`](../site/package.json) 与 [`site/pnpm-lock.yaml`](../site/pnpm-lock.yaml)）。
2. **根包零第三方依赖边界保持不变**：根目录 [`package.json`](../package.json) 未引入任何第三方依赖，`src/protocol/`、`src/state/`、`src/storage/`、`src/cli/` 与 `tools/pipeline/` 继续保持 100% 零第三方运行时依赖的原生 Node 26 / 浏览器 ESM 实现。
3. **严格 `<meta>` CSP 边界**：由于 GitHub Pages 不下发 HTTP CSP 响应头，[`ShopLayout.astro`](../site/src/layouts/ShopLayout.astro) 与根语言引导页 [`site/src/pages/index.astro`](../site/src/pages/index.astro) 均内置严格 `<meta http-equiv="Content-Security-Policy">`：
   `default-src 'self'; script-src 'self'; style-src 'self'; worker-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'self'; object-src 'none'; form-action 'self'`
   - 设置 [`site/astro.config.mjs`](../site/astro.config.mjs) `build.inlineStylesheets: 'never'` 禁止内联 `<style>`；
   - 预渲染防闪烁主题初始化（[`theme-init.js`](../site/public/scripts/theme-init.js)）与语言跳转（[`lang-redirect.js`](../site/public/scripts/lang-redirect.js)）全部以外部静态 JS 挂载，HTML 内无任何可执行内联 `<script>` 与内联 `style=` 属性；静态引导数据仅通过 `<script type="application/json">` 安全转义传递。

---

## 2. 本阶段交付清单

### 2.1 Astro 静态商店子包（[`site/`](../site/package.json)）

| 模块路径 | 职责与实现要点 |
| --- | --- |
| [`site/package.json`](../site/package.json) · [`site/astro.config.mjs`](../site/astro.config.mjs) · [`site/tsconfig.json`](../site/tsconfig.json) | 独立 `pnpm@12.22.0` + `astro@7.4.14` 静态输出（`output: 'static'`、`inlineStylesheets: 'never'`、`trailingSlash: 'always'`），开放仓库根目录给 Vite 读取共享 [`src/protocol/index.mjs`](../src/protocol/index.mjs) |
| [`site/src/lib/revocation-match.mjs`](../site/src/lib/revocation-match.mjs) | 按 `spec/registry-v1.d.ts` 实现全部 5 类 `RevocationSelector`（`id`、`versions`、`zip`、`unit-hash`、`key`）对外层包及 `bundle` 全子单元的精准匹配，及最高执行等级推导 |
| [`site/src/lib/search-core.mjs`](../site/src/lib/search-core.mjs) | Unicode NFKC 标准化、大小写折叠、中文双字切片与单字子串检索、拉丁词分词；同组并集/跨组交集/多标签全命中；全撤架项默认隐藏而精确 ID 可直达 |
| [`site/src/lib/handoff.mjs`](../site/src/lib/handoff.mjs) | 严格 HTTPS Origin 校验（拒绝 `http:`、凭据、非根路径、查询与片段），生成网页 `#InstallIntent`、桌面 `weftale://install?...` 深链与单插件 GitHub Release `ext-<id>-release/<sha256hex>.zip` 下载链接 |
| [`site/src/lib/i18n.ts`](../site/src/lib/i18n.ts) | 完整 `zh-CN` / `en` 双语界面辞典与 [`categories.json`](../policy/taxonomy/categories.json) 分类映射；严格保持扩展作者填报的 `name`/`summary`/`notice`/`yanked.reason` 原文输出不做机翻 |
| [`site/src/lib/snapshot.ts`](../site/src/lib/snapshot.ts) | SSG 构建期数据加载器：读取 `SHOP_DIST_V1_DIR`，以 `verifyRoot` / `acceptCatalogHead` / `acceptRevocationList` / `verifyReference` / `verifyManifest`（配合 `nodeVerifyFallback`）核验完整 `/v1/` 对象链并生成预渲染视图数据 |
| [`site/src/styles/tokens.css`](../site/src/styles/tokens.css) · [`site/src/styles/global.css`](../site/src/styles/global.css) | 继承 [`weftale/DESIGN.md`](../../weftale/DESIGN.md) **Primer Tactile** 四级画布分层、浅/深色切换、`serious-mode` 简约模式、`@media (prefers-reduced-motion: reduce)` 与冷轧金属零信任审计面板样式 |
| [`site/src/layouts/ShopLayout.astro`](../site/src/layouts/ShopLayout.astro) · [`site/src/components/`](../site/src/components/PackageCard.astro) | 对称双语导航、路径保持切换器、实时验签信任状态条（`#live-trust-bar`）、`CopyField` / `ExecutionBadge` / `PackageCard` / `PermissionsMatrix` |
| [`site/src/views/`](../site/src/views/HomeView.astro) · [`site/src/pages/`](../site/src/pages/index.astro) | 对称输出 `/zh/...` 与 `/en/...` 全部首页、目录搜索页（`browse`）、扩展审计与安装交接页（`pkg/[id]`）、安全透明中心（`trust`）及发布与本地校验页（`publish`） |
| [`site/src/scripts/live-verify.ts`](../site/src/scripts/live-verify.ts) | 页面加载即以简单 CORS `GET`（`cache: 'no-cache'`、无自定义预检头）拉取 `/v1/head.json` 与 `/v1/revocations.json`，调用原生 WebCrypto `ML-DSA-65` 验签，失败或 `CRYPTO_UNAVAILABLE` 时诚实标示并锁定在线安装入口 |
| [`site/src/scripts/search-worker.ts`](../site/src/scripts/search-worker.ts) · [`browse-island.ts`](../site/src/scripts/browse-island.ts) | 同源模块 Web Worker（无 `blob:` URL）按摘要验证并缓存 `CatalogDirectory` 与 `CatalogPage`，逐分片流式反馈扫描进度后再宣告无结果 |
| [`site/src/scripts/pkg-handoff.ts`](../site/src/scripts/pkg-handoff.ts) · [`trust-live.ts`](../site/src/scripts/trust-live.ts) · [`publish-validator.ts`](../site/src/scripts/publish-validator.ts) | 详情页订阅实时吊销状态并立即拦截构建后新吊销版本；透明中心同步最新吊销规则表；发布页提供 100% 纯浏览器离线 `Submission`/`ReleaseProposal`（含开发者 `ML-DSA-65` 签名）拖放校验器 |

### 2.2 演示生成器、工作流合流改造与验证脚本

- **合成演示树生成器**：[`tools/site/generate-demo-v1.mjs`](../tools/site/generate-demo-v1.mjs) 与 [`tools/site/build-demo.mjs`](../tools/site/build-demo.mjs)，构造涵盖 `resourcepack`、`datapack`、`isolated-codec plugin`、`trusted-realm plugin`、`desktop-only mod` 与 `bundle`（含已撤架与已吊销版本、跨包真实依赖及完整 `ML-DSA-65`/`SLH-DSA-SHA2-192s` 签名）的 6 个合成扩展及完整 `/v1/` 目录树。
- **控制面与工作流无缝整合**：
  - 更新 [`tools/pipeline/catalog-builder.mjs`](../tools/pipeline/catalog-builder.mjs) 与 [`tools/pipeline/ci-stage.mjs`](../tools/pipeline/ci-stage.mjs)（新增 `packSiteBundle`、`unpackSiteBundle` 与 `mergeSiteIntoDist` / `merge-site` 子命令），强行写入 `CNAME` 与 `.nojekyll` 并在合并前后复核 `verifyPreservationGate`，将前端静态产物打成确定性 `site-bundle-<sha256>.json.gz` 存至月度账本 `ledger-YYYY-MM`，确保 [`revoke-fast.yml`](../.github/workflows/revoke-fast.yml) 与 [`renew-metadata.yml`](../.github/workflows/renew-metadata.yml) 续签/紧急吊销时完整保留前端站点；
  - 更新 [`release-pages.yml`](../.github/workflows/release-pages.yml) 在特权 `catalog-signing` 作业之后插入非特权 `build-site` 作业，并在 [`pr-check.yml`](../.github/workflows/pr-check.yml) 增加 `site-demo-check`（均使用锁定 40 位 SHA 的官方 Actions 与 `--ignore-scripts`）。
- **自动化测试与浏览器端到端脚本**：[`test/site-core.test.mjs`](../test/site-core.test.mjs) 与 [`scripts/run-site-browser-verify.mjs`](../scripts/run-site-browser-verify.mjs)。

---

## 3. 实测验证结果（最终改动后执行）

1. **Astro 演示构建与 HTML/CSP 合规审计（`pnpm --dir site build:demo`）**：
   - 生成 **21** 份对称中英静态 HTML（`/`、`/zh/`、`/en/`、`/browse/`、`/trust/`、`/publish/` 与 6 个 `/pkg/<id>/`）；
   - 同源模块 Worker 编译输出 `/_astro/search-worker-*.js`（零 `blob:` URL）；输出目录自动写入 `CNAME` 与 `.nojekyll`；
   - 全量 HTML 审计：`violations: []`（21 份页面均有严格 `<meta http-equiv="Content-Security-Policy">` 且无 `frame-ancestors` 告警，零 `<style>`、零 `style=` 属性、零可执行内联 `<script>`）。
2. **全量单元测试（`npm test`）**：
   - 全部 **157 项测试（11 个测试套件）通过，0 失败，0 跳过**（覆盖既有 P1/P2/CLI/管线 151 项与新增 [`test/site-core.test.mjs`](../test/site-core.test.mjs) 6 项）。
3. **无头 Microsoft Edge 端到端浏览器实测（`node scripts/run-site-browser-verify.mjs`）**：
   - 浏览器环境：`HeadlessChrome/158.0.0.0 ... Edg/158.0.0.0`（隔离临时用户目录，零控制台错误、零未捕获异常、零 CSP 违规）；
   - 验证通过全部 7 组端到端断言：
     - 根 `/` 语言引导跳转 + `/zh/pkg/atelier.amber-folio/` ↔ `/en/pkg/atelier.amber-folio/` 保留子路径切换与作者标题原文保留；
     - 深浅色主题与 `serious-mode` 简约模式开关跨导航持久化；
     - `/zh/` 客户端原生 WebCrypto `ML-DSA-65` 实时验签 `/v1/head.json` 与 `/v1/revocations.json`；
     - `/zh/browse/` 同源 Web Worker 分片搜索（中文词汇排名检索、唯一关键词、以及 `mod + desktop` 跨组交集）；
     - 构建后动态注入新签名的 `seq + 1` 吊销规则（`rev-2026-live-099`）后访问 `/zh/pkg/atelier.amber-folio/`，详情页立即标红告警并锁定 Web 交接、Release 下载与桌面端深链按钮；
     - `/zh/trust/` 表格动态呈现实时吊销列表；
     - `/zh/publish/` 纯本地 WebCrypto 验签真 `Submission` 通过（`VERIFIED`），篡改 1 处摘要立即拦截报 `SIGNATURE_INVALID`（`BLOCKED`）；
     - Desktop（`1440×900`）与 Mobile（`390×844`）全页零横向溢出并完成视觉截图核验。
4. **TypeScript 严格契约与自检、工作流语法检查**：
   - `tsc --ignoreConfig --strict --noEmit --target es2022 --lib es2023,dom --module nodenext --moduleResolution nodenext spec/contract-cases.ts spec/api-cases.mts` 通过（exit 0）；
   - `npm run shop -- verify --self-test` 通过；
   - 4 份 GitHub Actions 工作流 YAML 经 PyYAML 解析全部有效，零 `pull_request_target`，全部 `uses:` 均锁定 40 位 Commit SHA。

---

## 4. 明确未完成与待后续阶段范围（不作夸大）

1. **Firefox / WebKit 浏览器引擎多端实测**：本轮已在 Linux 无头 Microsoft Edge/Chromium 158 完成完整端到端实测；随后已在 **Mozilla Firefox 161.0.1（WebDriver BiDi）** 补跑多引擎实测（实测 `ML-DSA-65` 返回 `CRYPTO_UNAVAILABLE` 并验证前端 fail-closed 锁定在线安装与 Worker/响应式行为，详见 [阶段 3 商店侧就绪报告](phase3-shop-readiness-report.md)）；**WebKit** 引擎实测仍待补跑。
2. **线上真实部署与 GitHub Protected Environments 配置**：当前本地尚未执行 `git init` 或远端推送，`shop.weftale.cbnv.me` DNS、Protected Environments 密钥、`ext-<id>-release` 实网归档与 `probe-live.mjs` 线上探活将在人类管理员建立远端仓库后实跑验证。
3. **Weftale 宿主阶段 3 安装闭环**：`weftale` 主仓库在本轮保持**完全只读、零改动**；商店页发出的 `#InstallIntent` 与 `weftale://` 意图仍待后续按 `weftale/AGENTS.md` 在私有设计文稿登记授权后再于主框架 P3 阶段接线落地。
