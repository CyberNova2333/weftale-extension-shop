<p align="center">
  <img src="site/public/favicon.svg" alt="Weftale 扩展商店" width="76" height="76" />
</p>

<h1 align="center">Weftale 扩展商店 (<code>weftale-extension-shop</code>)</h1>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0--only-blue.svg" alt="License: AGPL-3.0-only" /></a>
  <a href="https://shop.weftale.cbnv.me/"><img src="https://img.shields.io/badge/Shop-shop.weftale.cbnv.me-0969da.svg" alt="Shop" /></a>
  <a href="https://github.com/CyberNova2333/weftale-extension-shop/actions/workflows/release-pages.yml"><img src="https://github.com/CyberNova2333/weftale-extension-shop/actions/workflows/release-pages.yml/badge.svg" alt="Deploy Pages" /></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node-%3E%3D26.14.0-339933.svg" alt="Node &gt;= 26.14.0" /></a>
</p>

<p align="center">
  <strong>简体中文</strong> | <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="https://shop.weftale.cbnv.me/">在线扩展商店</a> · <a href="#核心能力与运行流">核心能力</a> · <a href="#快速开始">快速开始</a> · <a href="#选型前常见问题">常见问题</a> · <a href="#阅读路径">阅读路径</a> · <a href="#许可协议与边界">许可协议</a>
</p>

[Weftale · 织叙](https://github.com/CyberNova2333/weftale) 官方扩展商店协议核心、安装器原语、发布流水线与双语静态前端仓库。站点采用 **GitHub Pages（`https://shop.weftale.cbnv.me/`，Astro 7 中英双语静态站 + `/v1/` 静态签名元数据 JSON）+ 单插件独立 GitHub Release（`ext-<id>-release/<sha256hex>.zip`）** 架构，配套月度不可变账本（`ledger-YYYY-MM`）、[`weftale-shop`](src/cli/weftale-shop.mjs) 命令行工具及零第三方运行库依赖的后量子验签与安装闭环核心。

协议与状态核心、纯安装器原语、`Root v1` 离线根锚点（[`trust/roots/1.json`](trust/roots/1.json)）、自动化发布工作流与线上 `https://shop.weftale.cbnv.me/` 已部署运行（`npm test` 167 项全过，覆盖 Chromium/Edge、Firefox 161 与 Linux WebKitGTK 实测）；扩展的最终宿主侧安装与激活由 [Weftale](https://github.com/CyberNova2333/weftale) 独立信任源（`https://trust.weftale.cbnv.me`）及 Tauri 2 原生宿主按 [`docs/p3-host-integration-spec.md`](docs/p3-host-integration-spec.md) 接入完成。

## 核心能力与运行流

- **严格 JSON / JCS 与 18 类契约对象**：内置零依赖严格 UTF-8 JSON 解析器（拒绝重复键、孤立代理、非规范空白与原型键）、JCS（RFC 8785）规范序列化、无构建后缀精确 SemVer 与闭开区间匹配，以及全部 18 类协议对象的结构与语义校验（[`src/protocol/`](src/protocol/index.mjs)）。
- **后量子双签、单调水位与防退避门禁**：支持 `ML-DSA-65` 开发者提案／发行／目录／吊销四角色隔离签名与 2-of-3 离线 `SLH-DSA-SHA2-192s` 根证书（支持连续换根与恢复根机制）；强制有效期、序号单调递增、日常吊销规则只增不删改及异步输入冻结复制。
- **四源拓扑与零服务器 CI 控制面**：[GitHub Actions](.github/workflows/release-pages.yml) 将 PR 无特权校验（[`pr-check.yml`](.github/workflows/pr-check.yml)）与三个隔离的 GitHub Protected Environments（`release-signing`、`revocation-signing`、`catalog-signing`）分离；目录只增保留门禁防回滚或丢包，历史发行 ZIP 按插件 ID 归档至独立 `ext-<id>-release`。
- **零依赖安装器原语（`@weftale-shop/installer`）**：提供严格的 `#InstallIntent` / `weftale://install`（含 Chromium `< 130` 兼容形态）解析、60 秒单次 128 位 `postMessage` challenge 代理、DAG 依赖闭包求解（`≤16` 层 / `≤128` 包）、权限规范 Diff、独占锁激活回滚及运行态吊销巡检（[`src/installer/`](src/installer/index.mjs)）。
- **严格 CSP 双语静态商店（`site/`）**：独立子包基于 **Astro 7.4.14**（`output: 'static'`）编译零内联脚本/样式页面，内置全站统一日夜场景切换、`zh`/`en` 双语路由、客户端实时 `ML-DSA-65` 验签、同源模块 Web Worker 分片搜索与纯本地提案／ZIP 离线校验工具。

## 能力定位与明确不能做什么

| 维度 | 能做到什么程度（已实现能力） | 明确不能做什么（非目标与硬限制） |
| :--- | :--- | :--- |
| 协议、状态与安装核心 | 严格 JSON/JCS、18 类对象校验、后量子双签、IndexedDB CAS 状态控制器（`adv-registry-v1`）与纯粹 P3 闭包／权限／激活原语；根包**零第三方运行库依赖** | **不信任**自签根、不放宽 `allowFallback` 默认值；默认只调用原生 WebCrypto，仅在 `NotSupportedError`（含 WebKit `'raw-public'` 二次探测）时调用显式注入的可信后端；函数本身不替代宿主 UI 裁决 |
| 静态分发与 Release 控制面 | `shop.weftale.cbnv.me/v1/` 托管 `/v1/head.json`、`revocations.json`、`roots/`、`objects/sha256/` 与 Astro UI；单插件包随 `ext-<id>-release` 独立发布，配合每 3 小时续签探活（[`renew-metadata.yml`](.github/workflows/renew-metadata.yml)） | GitHub Pages 不托管任何扩展 ZIP 二进制；`catalog` / `revocation` / `release` 三密钥分置 Protected Environments，**不把离线 `SLH-DSA` 根私钥接入 CI**；禁止修改或删除历史 `submissions/` 提单 |
| 商店前端与浏览器验签 | 原生支持 `ML-DSA-65` 的现代 Chromium/Edge 可在商店页完成实时验签并解锁安装入口；无 JS 时详情页仍完整可读源码、Commit、指纹与权限清单 | 商店前端**不持有安装权限或宿主密钥**；当浏览器不支持原生 `ML-DSA-65`（如未配置受托兼容后端的 Firefox 161 / WebKit）时诚实返回 `CRYPTO_UNAVAILABLE` 并**锁定一键安装入口**，绝不静默降级 |
| 扩展包归属与许可隔离 | 每个扩展包保留原作者声明（`MIT`、`AGPL-3.0-only`、`CC-BY-4.0` 等），在独立签名清单与独立 `ext-<id>-release` 中明确标注 | **不用仓库的 AGPLv3 强行覆盖外部扩展插件 Release**；主商店目录初始公开在架数取决于已合并且通过核验的 `submissions/` 提单（本地演示需显式运行 `pnpm --dir site build:demo`） |

```mermaid
flowchart LR
  Submit["创作者提单 (submissions/)"] --> PR["pr-check.yml 无特权校验"]
  PR --> Stage["Protected Environments 角色隔离签名"]
  Stage --> Rel["ext-&lt;id&gt;-release + ledger-YYYY-MM"]
  Stage --> Pages["GitHub Pages (shop.weftale.cbnv.me/v1/ + Astro UI)"]
  Pages --> Shop["商店浏览与客户端实时 ML-DSA-65 验签"]
  Shop -->|"只读 InstallIntent / challenge"| Host["Weftale 独立信任源 (trust.weftale.cbnv.me / Tauri 2)"]
  Rel -->|"下载 &lt;sha256hex&gt;.zip 并核验哈希"| Host
```

## 快速开始

### 扩展开发者：免克隆下载单文件 CLI 并提交 PR（推荐）

无需克隆本仓库与历史提单目录，直接下载独立发布的零依赖 [`weftale-shop.mjs`](https://shop.weftale.cbnv.me/cli/weftale-shop.mjs)（需 **Node.js `>=26.14.0`**）：

```sh
curl -fsSLO https://shop.weftale.cbnv.me/cli/weftale-shop.mjs
curl -fsSLO https://shop.weftale.cbnv.me/cli/weftale-shop.mjs.sha256
sha256sum -c weftale-shop.mjs.sha256

# 校验包体、签名并免克隆直接经 GitHub API 创建单文件 PR（需先 gh auth login 或设 GH_TOKEN）
node ./weftale-shop.mjs inspect-zip ./my-pack.zip --environments browser,desktop
node ./weftale-shop.mjs propose ./my-pack.zip --key ~/keys/pub.pem ... --out ./proposal.json
node ./weftale-shop.mjs submit ./proposal.json
```

也可直接在 [发布与本地校验页](https://shop.weftale.cbnv.me/zh/publish/) 本地校验 `proposal.json`，通过后一键复制规范 JCS JSON 并跳转 GitHub 网页新建文件发起 PR。

### 维护者与贡献者：完整仓库开发及稀疏浅克隆

核心协议、CLI 与单元测试基于 **Node.js `>=26.14.0`**，无需安装任何第三方 npm 依赖；静态前端子包位于 [`site/package.json`](site/package.json)，使用 **pnpm `12.x`** 与 **Astro `7.4.14`**。如需克隆源码又想跳过全量提单历史，可使用稀疏浅克隆：

```sh
git clone --filter=blob:none --depth=1 --sparse https://github.com/CyberNova2333/weftale-extension-shop.git
cd weftale-extension-shop
git sparse-checkout set --no-cone '/*' '!/submissions/**' '!/policy/owners/**'

# 1. 运行全量核心与流水线测试及密码学自检
npm test
npm run shop -- verify --self-test

# 2. 构建并本地预览合成演示数据版双语扩展商店（同时产出 dist/cli/weftale-shop.mjs）
pnpm --dir site install --frozen-lockfile --ignore-scripts
pnpm --dir site build:demo
pnpm --dir site preview --host 127.0.0.1 --port 4321
```

常用开发、校验、跨引擎实测与提单工具命令索引：

| 目标场景 | 执行命令 | 说明与详细入口 |
| :--- | :--- | :--- |
| CLI 校验、签名与免克隆提 PR | `npm run shop -- --help` / `npm run build:cli` | 支持 `keygen`、`inspect-zip`、`propose`、`yank`、`submit`、`verify` 与打包单文件 CLI；见 [CLI 源码](src/cli/weftale-shop.mjs) |
| TypeScript 严格契约检查 | `tsc --ignoreConfig --strict --noEmit --target es2022 --lib es2023,dom --module nodenext --moduleResolution nodenext spec/contract-cases.ts spec/api-cases.mts spec/installer-cases.mts` | 验证协议导出、状态机与安装器类型正反例 |
| 三引擎浏览器端到端实测 | `node scripts/run-site-browser-verify.mjs` / `run-site-firefox-verify.mjs` / `run-site-webkit-verify.mjs` | 覆盖 Chromium/Edge、Firefox WebDriver BiDi 与 WebKitWebDriver；见 [阶段 3 就绪报告](docs/phase3-shop-readiness-report.md) |
| 全生命周期离线干跑预演 | `node scripts/run-release-dry-run.mjs` | 在隔离临时目录完整演练 `keygen` → `root init` → `propose` → 发布 → `fast-revoke` |
| 制作示例包并提交商店 PR | `node examples/starter-datapack/build-sample-zip.mjs` | 原创最小 Datapack 打包、签名与首单提交指引见 [`examples/starter-datapack/README.md`](examples/starter-datapack/README.md) |

浏览器端最小 ESM 调用示例（[`src/protocol/index.mjs`](src/protocol/index.mjs)）：

```js
import { parseStrictJSON, validateDocument, verifyManifest } from './src/protocol/index.mjs';

const intent = validateDocument(
  parseStrictJSON(bytes, { canonical: true }),
  { kind: 'install-intent' },
);

// trustedRoot 必须来自宿主已建立的可信锚点与持久化状态
const candidate = await verifyManifest(manifestBytes, { trustedRoot, now: Date.now() });
```

`validateDocument` 仅证明结构合规；`verifyManifest` 返回深冻结快照，仍须与可信目录头、吊销列表、完整 ZIP `SHA-256`、`InstallClosure` 及独立信任源用户裁决共同闭环。

## 选型前常见问题

### 为什么采用 GitHub Pages + 单插件独立 Release，而不是自建后端？

GitHub Pages 仅承载 Astro 静态页面与内容寻址的 `/v1/` JSON 元数据，彻底避开 Pages 单站 `1 GiB` 容量上限；每个扩展按 `ext-<id>-release/<sha256hex>.zip` 独立归档，大包或历史版本互不挤占，同时让控制面可完全审计、零自建服务器运维。

### 商店网页能直接跳过宿主把扩展装进浏览器吗？遇到 Firefox / WebKit 不支持 `ML-DSA-65` 怎么办？

不能。`https://shop.weftale.cbnv.me` 是无特权发现与校验展示源，只向 `https://trust.weftale.cbnv.me` 或桌面深链 `weftale://install` 传递只读 `InstallIntent`。客户端原生 WebCrypto 不支持 `ML-DSA-65` 时会诚实报告 `CRYPTO_UNAVAILABLE` 并禁用一键安装按钮；完整 `verifyFallback` 适配位于 [Weftale](https://github.com/CyberNova2333/weftale) 独立信任页。

### 为什么根目录没有任何第三方 npm 运行依赖，只有 `site/` 引入了 `Astro`？

`src/protocol/`、`src/state/`、`src/storage/`、`src/installer/` 与 `src/cli/` 需要直接被浏览器、Node CLI 与未来宿主内嵌复用，保持零第三方运行时依赖可避免供应链膨胀与循环升级风险；静态前端子包 [`site/`](site/package.json) 的 `Astro` 仅在构建期生成静态 HTML 与原生脚本。

### 提交到商店的扩展插件会自动变成 AGPLv3 吗？

不会。本仓库的 AGPLv3 许可仅约束商店项目自身源码，不会覆盖通过 `ext-<id>-release` 发布的第三方或个人扩展包，各插件仍依其清单与包内声明的协议授权分发。

### 扩展开发者提单需要先完整 `git clone` 本仓库吗？

不需要。开发者可直接从 Pages 下载单文件 [`weftale-shop.mjs`](https://shop.weftale.cbnv.me/cli/weftale-shop.mjs) 配合 `weftale-shop submit` 通过 GitHub API 单文件发起 PR，或在 `/zh/publish/` 校验页一键生成网页建文件链接；贡献代码时也可用 `git clone --filter=blob:none --depth=1 --sparse` 跳过历史提单目录。

## 阅读路径

| 读者目标 | 推荐文档与代码入口 | 说明 |
| :--- | :--- | :--- |
| 了解整体拓扑、双源隔离与环境配置 | [`docs/github-pages-architecture.md`](docs/github-pages-architecture.md) · [`docs/launch-runbook.md`](docs/launch-runbook.md) | 四源架构设计、Protected Environments、Ruleset 与上线／应急吊销手册 |
| 查阅协议数据模型与阶段实施记录 | [`docs/registry-v1.md`](docs/registry-v1.md) · [`spec/registry-v1.d.ts`](spec/registry-v1.d.ts) | 18 类公共对象字段、签名域分离与防回滚规则 |
| 对接 Weftale 宿主 P3 安装闭环 | [`docs/p3-host-integration-spec.md`](docs/p3-host-integration-spec.md) · [`src/installer/index.mjs`](src/installer/index.mjs) | `RegistryCoordinator`、Web Locks / 原生互斥与 Tauri 5 条白名单路由规格 |
| 查看各阶段验证与实机测试报告 | [`docs/phase3-shop-readiness-report.md`](docs/phase3-shop-readiness-report.md) · [`docs/phase2-implementation-report.md`](docs/phase2-implementation-report.md) | 三引擎实测、全流程干跑预演与严格 CSP 审计细节 |
| 提交首个扩展包到商店 | [`examples/starter-datapack/README.md`](examples/starter-datapack/README.md) · [`policy/owners/README.md`](policy/owners/README.md) | `starter.hello-chronicle` 示例打包、签名与 PR 准入流程 |

## 许可协议与边界

- **仓库自身源码（纯 AGPLv3）**：本仓库自身的全部源码（包括 `src/` 核心协议、安装器原语与 CLI、`tools/` 控制面流水线工具、`site/` 双语静态商店前端源码及仓库内文档）均以纯 **[GNU Affero General Public License v3.0](LICENSE)**（`AGPL-3.0-only`）开源分发，**不附带额外的第 7 条附加条款，也不对仓库发布的扩展包施加传染性或强制重授权覆盖**。
- **各个扩展包的独立许可**：经本商店目录索引或在各个独立插件 GitHub Release（`ext-<id>-release`）分发的扩展包，**不适用本仓库整体的 AGPLv3 强制覆盖；各个插件的许可协议一律以各个插件清单（`manifest.signed.license`）及各自发布物内的实际许可声明为准**。
- **依赖与致谢**：根包 [`package.json`](package.json) 对第三方运行时零依赖；前端静态构建子包 [`site/`](site/package.json) 仅在构建期使用 [Astro](https://astro.build/)（`7.4.14`，MIT 许可）。本项目为 [Weftale](https://github.com/CyberNova2333/weftale) 配套生态基础设施，仓内不含第三方商业剧本或音画资产。
