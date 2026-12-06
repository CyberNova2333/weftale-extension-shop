# Weftale Extension Shop

weftale 扩展商店的协议与实现。数据层与托管方案已定型为 **GitHub Pages（`https://shop.weftale.cbnv.me`，Astro 7 中英双语静态站 + `/v1/` 静态元数据 JSON）+ 单插件独立 GitHub Release（`ext-<id>-release/<sha256hex>.zip`）**，辅以月度状态账本与独立后量子信任验证。项目目录与现有远端仓库名为 `weftale-extension-shop`；“extension store”指同一建设目标。

**当前阶段：P1 已完成；P2 商店侧双页面浏览器验收已通过（主框架 Linux WebKitGTK 原生契约待补）；阶段 1 CLI/控制面、阶段 2 Astro 7 双语静态前端（已实测 Edge 158 与 Firefox 161.0.1），以及阶段 3 商店侧纯安装器核心 [`src/installer/`](src/installer/index.mjs)、上线样板与宿主 P3 接入规格草案已落地（2026-12-06），全量 `npm test` 163 项通过。** 尚未完成 WebKit 浏览器实测、线上 GitHub 仓库部署及 `weftale` 宿主侧编码接入；当前不能从商店完成生产安装。

## 阅读路径

| 文件 | 用途 |
| --- | --- |
| [GitHub Pages 架构设计](docs/github-pages-architecture.md) | **已定型方案**：四源拓扑、单插件独立 Release、月度账本、Protected Environments、Astro 7 中英双语前端与 P3 闭环 |
| [Weftale 宿主阶段 3 接入规格](docs/p3-host-integration-spec.md) | 面向主框架私有设计文稿的 P3 接口登记草案、Web/Tauri 落点、Rust 5 条白名单路由与四层验收矩阵 |
| [上线与运维手册](docs/launch-runbook.md) | 离线 2-of-3 `SLH-DSA` 根仪式、Protected Environments 配置、分支 Ruleset 与紧急吊销 SOP |
| [起步示例数据包](examples/starter-datapack/README.md) | 原创 `starter.hello-chronicle` 示例打 ZIP、本地签名与首个 PR 指引 |
| [阶段 3 商店侧就绪报告](docs/phase3-shop-readiness-report.md) | 纯 `src/installer/` P3 核心、Firefox 161 实测结果、全流程干跑预演与全量回归 |
| [阶段 2 实施记录](docs/phase2-implementation-report.md) | `site/` Astro 7 中英双语前端、严格 `<meta>` CSP 审计、客户端实时验签与 Edge 158 端到端实测 |
| [阶段 0/1 实施记录](docs/phase1-implementation-report.md) | 双页面 Edge 验收、`weftale-shop` CLI、控制面工具与 GitHub Actions 工作流 |
| [架构与静态分发协议 v1](docs/registry-v1.md) | 发行对象、根和吊销、PR/发布、跨 Origin 安装、更新回滚及宿主接点 |
| [实施登记](docs/implementation-plan.md) | 本批范围、实施参数与后续顺序 |
| [P1 实施与验收记录](docs/implementation-report.md) | 协议核心、104 项测试与实际限制 |
| [P2 宿主接入与 Registry 状态层](docs/p2-host-foundation.md) | 受管装载、宿主绑定、状态控制器与 IndexedDB CAS 设计 |
| [P2 实施与验收记录](docs/p2-implementation-report.md) | 当前实现范围、测试结果、原生验收阻塞与后续门槛 |
| [协议数据类型](spec/registry-v1.d.ts) | 外部 JSON 数据契约 |
| [运行时入口](src/protocol/index.mjs) · [API 类型](src/protocol/index.d.mts) · [安装器入口](src/installer/index.mjs) | 校验、签名、状态与纯粹 P3 闭包/事务函数 |
| [设计复核](docs/design-review.md) | 主框架固定源码证据及设计阶段结论 |
| [类型用例](spec/contract-cases.ts) · [API 用例](spec/api-cases.mts) · [安装器用例](spec/installer-cases.mts) | 编译期正反例；运行时测试位于 `test/` |

## 已实现的能力

- 严格 UTF-8 JSON、重复键拒绝、JCS、Base64url、字节/深度/节点预算。
- 18 类公共对象的结构及对象内语义校验，包括角色、单元执行等级、版本与环境依赖、目录排序、回执图的环和深度。
- 无构建后缀的 SemVer、精确版本和闭开区间；大数字组件按字符串比较，不丢精度。
- SHA-256、公钥指纹、域分离签名字节、开发者与发行双签、SLH 根阈值及连续旧/新根轮换。
- 根和在线元数据的时间检查、序号下限、低序号、同序异文、日常吊销规则不可删改，以及退役发行密钥的精确历史清单许可。
- 所有异步验签输入先复制并冻结；验收结果是候选，交由可信宿主完成状态比较和原子提交。

核心不依赖 Node、Tauri、UI 框架或第三方运行库。默认使用 WebCrypto；仅在原生抛出 `NotSupportedError` 时调用可信宿主显式注入的兼容验签器。原生 false、数据错误、操作错误均失败。算法不可用返回 `CRYPTO_UNAVAILABLE`，不会下载实现或降低安全级别。

## 本地运行

本批在 Node **26.14.0** 验证。核心与 CLI 测试使用 Node 内置 `test/assert/crypto`，无需安装第三方依赖；前端子包独立位于 `site/`（`pnpm@12.22.0` + `astro@7.4.14`）。

```sh
npm test
npm run shop -- --help
npm run shop -- verify --self-test
npm run check -- --help
pnpm --dir site install --frozen-lockfile --ignore-scripts
pnpm --dir site build:demo
node scripts/run-site-browser-verify.mjs
node scripts/run-site-firefox-verify.mjs
node scripts/run-release-dry-run.mjs
```

检查一个规范 JSON 文件的结构：

```sh
npm run check -- ./candidate.json --kind proposal
```

默认输出 `signatureStatus: "not-checked"`。结构合法不能说明签名可信、命名空间归属正确或允许安装。加上 `--verify` 可以验证提案中的真实开发者签名，但这仍仅说明该密钥签署过提案。

发行清单、根、目录头与吊销列表验签，必须同时提供已由独立渠道信任的根文件及其完整规范字节指纹：

```sh
npm run check -- ./manifest.json --kind manifest --verify \
  --trusted-root ./trusted-root.json \
  --trusted-root-sha256 'sha256:<独立取得的64位小写十六进制指纹>'
```

上面的指纹是格式示意，使用时替换为实际可信配置。对陌生根现场计算一个指纹不会建立信任。CLI 使用原生 WebCrypto；需要兼容后端的宿主应使用模块 API 并配置已审核的本地实现。

在线元数据可以用 `--previous` 指定**此前已接受的同类原文**，历史发行清单可以用 `--retired-approvals` 指定根固定的批准表。CLI 无网络或信任存储写入；输出的 `candidateWatermark` 尚未提交。连续换根输出 `recoveryRequired: true` 时，必须先验证恢复基线并完成宿主原子恢复。

## 浏览器验证

运行 `node scripts/browser-smoke-server.mjs`，打开它打印的 loopback URL，验证完成后用 Ctrl+C 关闭服务器。该页面直接加载生产 ESM，并分别显示基础检查、原生签名验证和不支持的算法；服务器只提供白名单模块及临时公开签名向量，私钥只存在于测试进程内存。

2026-12-04 的实际 Edge/Chromium 验证中，8 项基础检查通过；ML-DSA-65 原生正例和篡改对照通过，SLH-DSA-SHA2-192s 原生不支持，验证器明确返回 `CRYPTO_UNAVAILABLE`。Node 的 SLH 根阈值测试使用真实密码库的显式测试兼容后端。这两项结果分别记录，不能据此宣称浏览器已有默认 SLH 支持。

## 浏览器与模块 API

```js
import {
  parseStrictJSON, validateDocument, verifyManifest,
} from './src/protocol/index.mjs';

// bytes 是已限定长度的 UTF-8 输入。
const intent = validateDocument(
  parseStrictJSON(bytes, { canonical: true }),
  { kind: 'install-intent' },
);

// trustedRoot 必须来自宿主已建立的信任状态。
const candidate = await verifyManifest(manifestBytes, {
  trustedRoot,
  now: Date.now(),
});
```

`validateDocument` 返回原对象，只证明结构合法。`verifyManifest` 返回深冻结快照与摘要，只证明规定签名和根角色授权；目录状态、吊销匹配、完整 ZIP、宿主能力、用户本次批准及安装互斥仍须分别验证。不要把 `InstallIntent` 或合法 challenge 当作安装授权。

`verifyRoot` 要求显式可信锚。普通换根必须连续且满足旧/新根阈值；同版本必须完整字节一致。`acceptCatalogHead` 与 `acceptRevocationList` 的 `previous` 也必须来自此前已接受状态。宿主必须在最终事务内重新比较最新状态，函数本身不提供数据库锁或跨窗口安装互斥。

类型检查可使用现有 TypeScript 7.0.2：

```sh
tsc --ignoreConfig --strict --noEmit --target es2022 --lib es2023,dom \
  --module nodenext --moduleResolution nodenext \
  spec/contract-cases.ts spec/api-cases.mts spec/installer-cases.mts
```

## 后续实施

已确认采用 **GitHub Pages + 单插件独立 GitHub Release + Astro 7 中英双语静态前端** 路线（见 [GitHub Pages 架构设计](docs/github-pages-architecture.md)、[上线与运维手册](docs/launch-runbook.md) 与 [阶段 3 商店侧就绪报告](docs/phase3-shop-readiness-report.md)）：
1. 仓库上线准备：配置三个 Protected Environments、Ruleset 保护与自定义域 DNS，推送后完成线上发布与 WebKit 跨引擎探活；
2. 阶段 3 宿主接线：按 [Weftale 宿主阶段 3 接入规格](docs/p3-host-integration-spec.md) 接入依赖图安装事务、Web Locks 互斥与运行态吊销巡检。完整主框架证据见 [weftale](https://github.com/CyberNova2333/weftale)。

## English overview

This repository contains the architecture and implementation of the Weftale extension shop across P1 (strict JSON/JCS, schema/semantic checks, post-quantum verification), P2 (registry state controller / IndexedDB CAS, verified by real dual-window Edge browser tests), Phase 1 (`weftale-shop` PQ CLI, admission policy skeleton, PR/release/catalog/preservation-gate pipeline tools, and GitHub Actions workflows), Phase 2 (isolated `site/` `astro@7.4.14` bilingual zh-CN/en static storefront with strict `<meta>` CSP, native WebCrypto `ML-DSA-65` live verification, progressive module Web Worker search, post-SSG live revocation interception, and local offline proposal validation, verified empirically across both headless Edge 158 and Firefox 161.0.1), and Phase 3 shop-side pure installer primitives (`src/installer/`: intent parsing, single-use challenge broker, DAG dependency closure solver, permission diffing, approval & activation transaction engine, and runtime revocation sweep), plus the host P3 integration spec ([`docs/p3-host-integration-spec.md`](docs/p3-host-integration-spec.md)), starter showcase generator ([`examples/starter-datapack/`](examples/starter-datapack/README.md)), and end-to-end production dry-run (`scripts/run-release-dry-run.mjs`), verified with 163 passing Node tests. The root core remains native ESM with zero third-party runtime dependencies.

The deployment and storefront architecture is finalized (2026-12-06) as **GitHub Pages (`https://shop.weftale.cbnv.me`, hosting the Astro 7 bilingual zh-CN/en static storefront and `/v1/` metadata JSON) + one dedicated GitHub Release per extension ID (`ext-<id>-release/<sha256hex>.zip`)** with monthly ledger snapshots and Protected Environments key custody. WebKit browser runs, live GitHub Actions deployment, and `weftale` host-side Phase 3 integration remain pending/upcoming and are not claimed as live-deployed. Native post-quantum support and explicit trusted fallback verification are reported separately.
