# Weftale 基于 GitHub Pages 与单插件独立 Release 的扩展商店架构设计

> **文档状态**：架构设计定稿（2026-12-06，待审阅）。本轮只落盘与修订设计文档，**未修改代码、未修改测试、未初始化本地 Git 仓、未修改隔壁 [`weftale`](../../weftale/README.md) 仓库**。尚未进入编码与联调的阶段能力不记为已实现或已通过验收。

---

## 1. 已定型架构决策与现状基线

### 1.1 已确认的 7 项核心决策

| 决策项 | 定型结论 | 核心理由 |
| --- | --- | --- |
| 协议衔接 | 完全复用 [`weftale-extension-shop`](../README.md) 既有 P1 协议校验与 P2 状态层/宿主接入基础，不破坏 [`spec/registry-v1.d.ts`](../spec/registry-v1.d.ts) | P1 18 类对象与后量子验签（104 项测试）、P2 状态机与 IndexedDB CAS（141 项测试）及 `weftale` P2 受管装载基础已落地 |
| 域名与路径 | 绑定独立自定义子域（目标 `https://shop.weftale.cbnv.me`），站点根路径即 `/v1/` | 与 P1 协议 `/v1/` 路径契约天然对齐，并与宿主外壳源、信任源及 `*.github.io` 默认站完全 Origin 隔离 |
| 二进制承载 | **GitHub Pages 仅托管前端与 `/v1/` 静态元数据 JSON；一个插件 ID 对应一个单独 GitHub Release**（`ext-<id>-release`） | 彻底规避 GitHub Pages 1 GiB 站点总量上限，历史包与大包随对应插件 Release 独立归档、互不挤压配额 |
| 在线密钥起步 | 离线根保持 **2-of-3 `SLH-DSA-SHA2-192s`** 永不入云；`release`/`catalog`/`revocation` 三把在线 **`ML-DSA-65`** 起步分别托管在三个独立 **GitHub Protected Environments** 并定时自动续签 | 零自建服务器即可跑通纯 GitHub Actions 控制面；文档透明标明平台管理员边界，后续按需迁至外部 OIDC 签名服务 |
| 前端技术栈 | **Astro 7（`7.4.x`）纯静态输出（`output: 'static'`）+ 原生 TypeScript 轻量交互岛** | 与 `cybernova-homepage` 对齐并在 Node 26 原生稳定运行；构建期预渲染详情与审计页，浏览器端复用 [`src/protocol/index.mjs`](../src/protocol/index.mjs) 实时验签并运行 Web Worker 渐进搜索 |
| 首版界面语言 | **首版即完整中英双语（`zh-CN` / `en`）** | 与 `weftale` 官方文档站保持一致；商店框架与审计文案双语输出，扩展自身的作者标题、简介与说明保留原文不做机翻 |
| 宿主 P3 边界 | 遵循 [`weftale/AGENTS.md`](../../weftale/AGENTS.md)：任何宿主新接口必须先在开发者本机私有设计文稿划改登记并获授权后再改代码 | 保护主框架契约边界，避免未登记先实现 |

### 1.2 隔壁 `weftale` 与当前仓库基线对齐

根据对 [`weftale`](../../weftale/README.md)（主线提交 `97a81389` 及当前未提交 P2 工作区）与本仓的核对，以下事实直接约束本设计：

1. **构建期冻结 RPM 不可在运行期新增大插件**：`runtime` 目标包含 15 个根插件，`editor` 目标含 `Author` 共 16 个，启动 60 秒内完成 JCS + SHA-256 核验（见 [`weftale/src/boot/main.ts`](../../weftale/src/boot/main.ts)）。商店只分发四档扩展单元（`datapack`、`resourcepack`、`plugin`、`mod`）与不可嵌套的 `bundle`，绝不改写 RPM。
2. **四档扩展与单文件 ESM 约束**：[`weftale/src/core/kernel/manifest.ts`](../../weftale/src/core/kernel/manifest.ts) 要求代码单元 `code/` 下有且仅有一个打包后的 ESM 入口，必须声明 `persistence`；[`inspect.ts`](../../weftale/src/core/kernel/inspect.ts) 对全包文件表做 JCS 后计算 `archiveHash`。`Author` 的剧情/媒体/多语言/皮肤/整项目 `bundle` 与扩展工坊均已落地，创作者可直接生成标准单元与 `ML-DSA-65` 签名包。
3. **执行隔离与双源 CSP 硬约束**：
   - 仅 `translate:codec@1` 运行在 `sandbox="allow-scripts"` 不透明源 iframe + 专用 Worker；普通 `plugin`/`mod` 与框架处于**同一 JavaScript realm**；`caps:net-fetch` 当前不可用。
   - [`weftale/build/web-origins.ts`](../../weftale/build/web-origins.ts) 将 Web 端拆分为外壳源（`https://weftale.cbnv.me`）与独立信任源（`https://trust.weftale.cbnv.me`）：**外壳 `shellCsp` 固定 `connect-src 'self'`**，**信任源 `trustCsp` 允许 `connect-src 'self' https:` 且 `frame-ancestors ${origins.shell}`**。因此 Web 端对商店元数据与校验的 HTTPS 请求天然落在独立信任源，**无需放宽外壳源 CSP**。
4. **P1 与 P2 既有成果**：
   - 本仓 P1 协议校验核心（[`src/protocol/`](../src/protocol/index.mjs)）已完成 18 类对象检查、`ML-DSA-65` / `SLH-DSA-SHA2-192s` 验签、JCS 与严格 SemVer 校验（104 项测试）。
   - 本仓 P2 状态控制器（[`src/state/controller.mjs`](../src/state/controller.mjs)）与 IndexedDB CAS（[`src/storage/indexeddb.mjs`](../src/storage/indexeddb.mjs)，`adv-registry-v1` 库）已实现，共 141 项 Node 测试通过；双页面 IndexedDB 浏览器报告与 `weftale` 侧 Linux WebKitGTK 契约仍待 P2 收尾实测（见 [`p2-implementation-report.md`](p2-implementation-report.md)）。
   - `weftale` 工作区已落地 `BootResult.registry`（`RegistryHostContext` + 私有 WeakMap 签发的一次性 `issueManaged`）、`KernelControl.loadManaged(bytes, permit)` 与 Tauri `host.module.discard`。

---

## 2. 四源信任拓扑与 Weftale 双源 CSP 对齐

```mermaid
flowchart TB
  subgraph GH["GitHub 仓库与控制面 (weftale-extension-shop)"]
    SRC["受保护 main 分支\nsubmissions/ · policy/ · security/ · trust/"]
    CI["GitHub Actions\n无特权 PR 检查 -> 隔离签名 -> 串行发布"]
    REL_EXT["单插件独立 Release (ext-&lt;id&gt;-release)\n&lt;sha256hex&gt;.zip (每版 1 个 ZIP)"]
    REL_LEDGER["月度状态账本 Release (ledger-YYYY-MM)\nVersionBinding · UnitBinding · 历史头/吊销"]
    PAGES["GitHub Pages (https://shop.weftale.cbnv.me)\nAstro 5 中英双语静态站 + /v1/ 静态元数据 JSON"]
  end

  subgraph WEB["Weftale Web 双源宿主"]
    SHELL["外壳源 (https://weftale.cbnv.me)\nCSP connect-src: 'self'\n解析 #InstallIntent · 协调器调 loadManaged"]
    TRUST["独立信任源 (https://trust.weftale.cbnv.me)\nCSP connect-src: 'self' https:\n拉取验签 /v1/ · adv-registry-v1 CAS · 用户确认 · 本地 ZIP 绑定核验"]
  end

  subgraph TAURI["Weftale Tauri 2 原生宿主"]
    NATIVE["Rust 原生层 + 独立 trust 源\n直拉 Pages 元数据与 Release ZIP · SHA-256 核验 · 原生信任存储"]
  end

  SRC --> CI
  CI -->|"1. 追加 &lt;sha256hex&gt;.zip"| REL_EXT
  CI -->|"2. 归档不可变账本"| REL_LEDGER
  CI -->|"3. 整站原子部署 (无 ZIP)"| PAGES
  PAGES -->|"HTTPS #InstallIntent (noopener, 无授权)"| SHELL
  PAGES -->|"weftale://install 深链"| NATIVE
  PAGES -->|"浏览器原生下载 &lt;a href&gt; (大/全量 ZIP)"| TRUST
  SHELL <-->|"MessageChannel"| TRUST
  TRUST -->|"CORS GET (no-cache, redirect=error)"| PAGES
  NATIVE -->|"HTTPS GET (元数据)"| PAGES
  NATIVE -->|"HTTPS GET + 白名单跟随 302 + SHA-256 核验"| REL_EXT
```

### 隔离原则

1. **四源互不共享存储**：
   - `weftale.cbnv.me`（外壳 Origin）：运行玩家与创作者界面、PixiJS 舞台及同 realm 扩展代码；**拿不到**商店信任存储或签发 `permit` 的私密能力。
   - `trust.weftale.cbnv.me`（宿主独立信任 Origin）：承载 `adv-registry-v1` IndexedDB CAS、用户本次操作批准 UI 及原生文件选择校验；被外壳通过 `iframe` 沙箱边界隔离。
   - `shop.weftale.cbnv.me`（商店 Origin）：**完全非受信的公开展示源**。即使商店 UI 遭到污染，它既无法读写宿主的 `adv-registry-v1` 或 `TrustStoreData`，也无法通过 `#InstallIntent` URL 伪造用户同意。自定义子域同时避免与账号下其他 `cybernova2333.github.io/*` 项目页共享同一个 Origin。
   - `github.com/.../releases/download/ext-<id>-release/`（归档托管源）：仅作为受内容寻址密码学摘要保护的不可变字节仓库，不托管可执行网页或信任状态。
2. **零放宽外壳 CSP**：保持 `weftale` 外壳页 `connect-src 'self'`，禁止加载外部商店脚本或直连任意 HTTPS 归档地址。

---

## 3. GitHub Pages + 单插件独立 Release 存储与分发契约

### 3.1 静态资源分层布局

**A. GitHub Pages 静态树（`https://shop.weftale.cbnv.me/`）**

仅存放 Astro 5 构建产物与全部 `/v1/` 静态 JSON 元数据（**不存放任何 `.zip` 二进制归档**，常规单页与 JSON 总规模即使扩展到上万个包也远低于 GitHub Pages 1 GiB 站点限制）：

```text
/
├── zh/                                       # 简体中文静态页面 (含首页、browse、pkg/<id>、trust、publish)
├── en/                                       # 英文静态页面 (完整对等路由)
├── index.html                                # 语言偏好引导与默认入口
├── _astro/                                   # Astro 构建的带指纹静态 CSS/ESM 与搜索 Worker
├── v1/
│   ├── head.json                             # 当前签名 CatalogHead (可变入口)
│   ├── revocations.json                      # 当前签名 RevocationList 全集 (可变入口)
│   ├── roots/<n>.json                        # 各代 SLH-DSA 签名根 (不可变对象)
│   ├── objects/sha256/<hex>.json             # Manifest、CatalogIndex、Directory、Page、Detail、RetiredApprovals (不可变)
│   ├── bindings/<id>/<version>.json          # VersionBinding 永久绑定 (不可变)
│   ├── units/<id>/<version>.json             # UnitBinding 内容绑定 (不可变)
│   └── history/<role>/<rootVersion>/<seq>.json # catalog / revocation 历史签名原文 (不可变)
```

> 注：若未来扩展与历史数量突破数百 MiB，可将 `bindings/`、`units/` 与非最近 N 期 `history/` 仅保留在 `ledger-YYYY-MM` 月度 Release 归档中，Pages 始终优先保障活跃 `/v1/head.json`、`revocations.json`、`roots/`、`objects/sha256/` 与前端页面。首版全量放入 Pages 以便浏览器端零障碍审计对账。

**B. 单插件独立 GitHub Release（Tag：`ext-<id>-release`）**

每个通过审核的独立扩展 ID 拥有且仅拥有一个专属 GitHub Release，追加存储该扩展所有已审核通过的历史版本 ZIP，同时满足 Git Ref 安全、URL 安全与 255 字节文件名上限：

| 要素 | 规范格式与示例 | 工程依据与防坑校验 |
| --- | --- | --- |
| Release Tag | `ext-<id>-release`<br>例：`ext-paper.studio-skin-release` | P1 `StableId` 仅允许 `[a-z0-9.-]`、点分段无连续点、无斜线、长 3–128；加上前后缀总长 `12..140` 字符，严格规避 Git Ref 禁止 `.lock` 结尾（如 `foo.lock`）和 `/` 编码歧义，与 `StableId` **1-to-1 可逆** |
| 资产文件名 | `<sha256hex>.zip`（68 字节）<br>例：`e3b0c442...955.zip` | ① 规避 `StableId`(128) + `SemVer`(256) 拼接超过系统/API 255 字节限制及 GitHub 自动清洗 `@` 等符号；② 不同版本因 `pack.json` 含 `version` 必然产生不同 SHA-256（若字节完全同库不同坐标也允许只读核验后确认内容一致）；③ 与 P1 `ManifestBody.artifact.url === '/v1/blobs/sha256/<sha256hex>.zip'`（[`validate.mjs`](../src/protocol/validate.mjs#L112)）**逐字符对齐，P1 代码零改动** |
| Release 下载 URL | `https://github.com/CyberNova2333/weftale-extension-shop/releases/download/ext-<id>-release/<sha256hex>.zip` | 由 `ManifestBody.id` 与 `ManifestBody.artifact.sha256` 唯一确定性推导，无需在双签正文中写死易变的平台路径 |
| Release 资产配额 | 单版本仅上传 1 个 `.zip`；单包体积上限浏览器 ≤64 MiB、桌面独占 ≤256 MiB | GitHub 单资产上限 2 GiB；单 Release 上限 1,000 个资产，因此单插件最多支持 1,000 个历史版本，CI 在 **900 个资产**时发出预警；禁止把 JSON 副文件塞进插件 Release 浪费槽位 |

### 3.2 为何不开启仓库级 Immutable Releases 及三层不可变替代防线

根据 GitHub Immutable Releases 规则，一旦 Release 从 Draft 转为 Published，**其资产列表即永久锁定，向已发布的 Release 追加上传新版本资产会直接返回 `422 Cannot upload assets to an immutable release`**。因此“一个插件 ID 一个单独的 Release”追加历史版本模式，**严禁在仓库设置开启 Immutable Releases**。

为在不依赖平台 Immutable Releases 开关的前提下保持等价甚至更强的不可变与防篡改保证，本设计建立**三层补偿防线**：

1. **应用层密码学不可变（核心防线，不依赖托管平台策略）**：
   - 每个版本均由开发者与商店 `release` 角色以 `ML-DSA-65` 双签同一份 `ManifestBody`，正文内强绑定 `artifact.sha256`、`artifact.bytes` 及全部 `units[].archiveHash`。
   - 即使 GitHub Release 资产被人为误替换或遭遇 CDN 损坏，宿主在装载前核对字节长度与 SHA-256 时必然以 `HASH_MISMATCH` 立即拒绝执行。
2. **CI 只增追加与读回幂等核验**：
   - 发布流水线禁止对 `ext-<id>-release` 执行删资产或覆盖上传；
   - 上传前先检查目标资产名 `<sha256hex>.zip` 是否已存在：若已存在，必须流式读回线上资产并逐字节核对长度与 SHA-256，**完全一致才视为幂等成功**，字节不符立即失败并阻断目录更新。
3. **GitHub Ruleset + 最小权限标签保护**：
   - 配置仓库 Ruleset 锁定 `ext-*-release` 与 `ledger-*` 标签模式：禁止删除、禁止强推（non-fast-forward）、仅允许受保护发布工作流/管理员创建；
   - `contents: write` 权限仅授予隔离的 `archive-immutable` 作业，校验作业与前端构建作业零写权限。

### 3.3 破解 GitHub Releases 302 与无 CORS 限制的双端分发闭环

向 `https://github.com/.../releases/download/...` 发起浏览器 `fetch()` 会遇到两项客观平台限制：① 端点返回 **HTTP 302** 跳转至 GitHub 对象存储节点（如 `objects.githubusercontent.com`），与零重定向安全策略 `redirect: 'error'` 冲突；② 响应链路不提供浏览器所需的 `Access-Control-Allow-Origin: *`，直接触发 CORS 错误。

**本设计不粉饰、不绕过浏览器安全机制，按两端实际平台能力分别给出诚实且同级别密码学安全的闭环：**

| 运行端 | 元数据与吊销获取 | ZIP 归档获取方式 | 密码学验证与装载路径 |
| --- | --- | --- | --- |
| **Tauri 2 原生宿主（桌面 / Android）** | Rust 原生层直拉 `https://shop.weftale.cbnv.me/v1/...`（或由独立 `trust` 源拉取后交验） | **一键直装**：Rust 原生 HTTP 客户端不受浏览器 CORS 限制，校验仅允许跳转至固定白名单域名（`github.com` → `release-assets.githubusercontent.com` / `objects.githubusercontent.com` 等经核实节点），按 `Manifest.artifact.bytes` 严格限流下载 | 下载完成后在 Rust/可信宿主内校验精确长度、`artifact.sha256`、全单元 `archiveHash` 与用户本次批准，交付 `loadManaged(bytes, permit)` |
| **纯浏览器 Web 宿主**（零外部代理基线） | 独立信任源 `https://trust.weftale.cbnv.me` 经 `trustCsp` (`connect-src 'self' https:`) 直接对 Pages 发起简单 CORS `GET`（`redirect: 'error'`），在浏览器本地完成根链、目录闭包、`Manifest` 双签与吊销全集验签 | **受管本地下载闭环**：① 用户在商店或宿主信任确认页点击标准的原生下载链接（`<a href="https://github.com/.../releases/download/ext-<id>-release/<sha256hex>.zip" rel="noopener">`），浏览器原生下载不触发 CORS `fetch`；② 用户在宿主独立信任确认页选择/拖入该本地 ZIP；③ 信任页按**已验签的 `Manifest`** 核对精确 `bytes`、`artifact.sha256` 与每单元 `archiveHash` | 校验完全匹配后，由同一可信协调器注入本地只读字节并签发 `permit` 调用 `KernelControl.loadManaged(bytes, permit)`；**若用户选错包、版本不符或下载文件被改字节，直接以 `HASH_MISMATCH` 拒绝，绝不退化为未受管手动导入** |
| **未来可选 Web 直装加速**（阶段 4） | 不变 | 若未来在 `shop.weftale.cbnv.me/v1/blobs/sha256/<hex>.zip` 挂载自有域名只读对象存储镜像或无状态边缘转发层（输出 `ACAO: *`、200 直出零重定向） | 因为 `Manifest.artifact.url` 始终保留 `/v1/blobs/sha256/<hex>.zip`，**历史包无需重签、P1/P2 代码零修改**即可让 Web 端平滑升级为纯浏览器一键直装 |

---

## 4. GitHub Pages 运维、串行状态账本与缓存/配额治理

### 4.1 HTTP 缓存与零 CORS 预检规则

GitHub Pages（Fastly 边缘网络）对静态文件默认返回 `Access-Control-Allow-Origin: *` 和约 `max-age=600`（10 分钟）缓存控制头，且**仓库无法自定义 HTTP 响应头**。客户端和前端必须遵守以下规则：

1. **禁止触发 CORS 预检**：GitHub Pages 不支持自定义 `Access-Control-Allow-Headers`。浏览器客户端向商店源发起跨源 `fetch()` 时**严禁手动添加 `If-None-Match` 或任何自定义请求头**，必须保持简单请求：
   - 可变元数据入口（`/v1/head.json`、`/v1/revocations.json`）：
     `fetch(url, { mode: 'cors', credentials: 'omit', cache: 'no-cache', redirect: 'error' })`
   - 不可变内容寻址对象（`/v1/objects/sha256/*`、`/v1/roots/*`）：
     `fetch(url, { mode: 'cors', credentials: 'omit', cache: 'force-cache', redirect: 'error' })`
2. **诚实界定紧急吊销传播延迟**：
   - 从安全维护者合并吊销 PR 到公网全面可见的最坏延迟 = `revoke-fast.yml 执行部署 (~1–3 分钟) + GitHub Pages Fastly 边缘缓存 (最长约 10 分钟)`，端到端通常在 **2–13 分钟** 窗口内收敛。
   - 因此不得在任何用户文档中宣称“毫秒/秒级全网即时生效”；吊销安全性由客户端 P2 状态控制器的单调 `sequence`、较短的 6 小时列表有效期及在线每 5 分钟/重连复验机制兜底。

### 4.2 串行部署、月度不可变账本与防覆盖门禁

`actions/deploy-pages` 以整站静态制品包为单位原子替换在线内容（同一部署内 `/v1/head.json` 与新增的 `/v1/objects/sha256/*.json` 同刻生效，不存在单文件撕裂窗口），但必须防止并发工作流彼此覆盖或丢弃历史不可变对象：

1. **全局单并发部署锁**：所有可能写入 GitHub Pages 的工作流（`release-pages.yml`、`revoke-fast.yml`、`renew-metadata.yml`）强制共享同一串行并发组：
   ```yaml
   concurrency:
     group: weftale-shop-pages-deploy
     cancel-in-progress: false
   ```
2. **`main` 分支洁净原则与 `ledger-YYYY-MM` 月度账本**：
   - `main` 分支仅接收经人工审核和 SSH 签名的 PR 提交（`submissions/`、`policy/`、`security/`、`trust/` 与代码/前端源码），**CI 永不向 `main` 自动提交机器生成文件或回写版本号**。
   - 每次发布成功后，将本批新生成的不可变元数据对象与历史水位回执写入**按月分桶的受保护 Release `ledger-YYYY-MM`**（如 `ledger-2026-12`）：
     - 存放内容：最新序号的 `head-<seq>.json`、`revocation-<seq>.json`、新晋 `VersionBinding`、`UnitBinding` 与当月 `ledger-manifest.json`（含全站累计所有历史不可变文件清单及 SHA-256）；
     - 容量测算：按每 2 小时续签一次吊销 + 每 6 小时合并续签目录 + 日常发布估算，每月约生成 370–500 个资产，远低于 GitHub 单 Release 1,000 资产上限；CI 达到 **900 资产**自动切分至 `ledger-YYYY-MM-p2`。
3. **发布前双门禁（缺一立即中止，绝不部署半残站点）**：
   - **三方水位对账门禁**：部署作业进入组装前，必须拉取公网当前 `https://shop.weftale.cbnv.me/v1/head.json` 与 `revocations.json` 并用可信根验签，核对：`ledger 最新记录水位 == 公网在线水位 < 本次待签发新序号`，彻底杜绝旧流水线排队覆盖新线上状态。
   - **全量不可变只增保留门禁**：对即将上传到 `actions/upload-pages-artifact` 的静态树逐文件比对历史账本，验证历史上曾经公开过的所有 `roots/*.json`、`bindings/**`、`units/**`、`history/**` 与仍在引用的 `objects/sha256/*.json` **100% 存在且逐字节 SHA-256 相同**；少一件或改一字节立即报错中断。

### 4.3 部署配额预算与防休眠机制

GitHub Pages 官方建议与限制包含每小时最多 10 次部署及每仓库合理构建频次，工作流按以下节奏运行：

| 场景 | 触发方式 | 频率 / 耗时预算 |
| --- | --- | --- |
| **常规元数据续签**（`renew-metadata.yml`） | 定时 `cron`（每 2 小时） | 每 **2 小时** 续签 `revocations.json`（有效期 6h），每 **6 小时** 在**同一次运行中合并**续签 `head.json`（有效期 24h）并单次原子部署，每日仅 ~12 次部署（平均 0.5 次/小时） |
| **常规上架 / Yank / 前端更新**（`release-pages.yml`） | `push` 到 `main`（合入多份 PR 或代码更新） | 自动合并同批次改动为单次部署，同时推进目录序号与页面 |
| **紧急安全吊销**（`revoke-fast.yml`） | `security/revocations/` 合并或安全维护者手动触发 | **快速通道**：直接从最新成功构建缓存/Pages 工件复用既有静态前端与不可变对象，仅重新签名并替换 `/v1/revocations.json` 与追加账本，跳过 Astro 重建，将部署时长压至 **1–2 分钟** |
| **60 天无提交 cron 防停用监控** | 独立只读外置探活（如个人主页/监控脚本巡检 `revocations.json`） | GitHub Actions 会在仓库连续 60 天无新提交时自动停用定时任务；外部探活在检测到 `expiresAt - now < 2.5h` 时触发告警或通过受控 `workflow_dispatch` 唤醒检查 |

---

## 5. 仓库布局、PR/发布控制面与工程密码边界

### 5.1 目标仓库目录结构

```text
weftale-extension-shop/
├── src/
│   ├── protocol/               # [已有 P1] 18 类对象校验、JCS、SemVer、后量子验签 (0 依赖 ESM)
│   ├── state/                  # [已有 P2] Registry 状态控制器与恢复基线校验
│   ├── storage/                # [已有 P2] IndexedDB 完整状态 CAS (adv-registry-v1)
│   └── cli/                    # [阶段 1 新增] weftale-shop 统一开发者与维护者命令行
├── site/                       # [阶段 2 新增] Astro 5 中英双语静态站 + Worker 搜索 + 客户端验签岛
├── tools/
│   ├── pipeline/               # [阶段 1 新增] PR 四段检查器、Release 归档器与 Pages 只增组装器
│   └── smoke/                  # [既有 scripts/ 整合] CLI 自检、浏览器冒烟与实网探活验证
├── submissions/
│   └── <namespace>/            # 开发者 PR 追加的 publish / yank JSON 提单 (禁止修改已合并历史)
├── policy/
│   ├── owners/                 # 命名空间归属表 (GitHub 数字主体 ID + ML-DSA-65 公钥 + 转移双签)
│   ├── admission/              # 体积阈值、禁止写入目标、包分类词表与保留前缀策略
│   └── recipes/                # 维护者审核登记的受控源码构建配方 (image digest + script)
├── security/
│   └── revocations/            # 安全维护者追加提交的吊销请求与事故安全日志
├── trust/
│   └── roots/                  # 离线 SLH-DSA 2-of-3 签发的各代根文件 (1.json, 2.json...)
├── spec/                       # [已有] registry-v1.d.ts 与 TypeScript 编译期正反例
├── docs/                       # 协议、GitHub Pages 架构设计、各阶段实施与验收报告
└── .github/
    ├── CODEOWNERS              # 受保护路径归属：policy/、security/、trust/、.github/workflows/
    └── workflows/
        ├── pr-check.yml        # PR 强制四段无特权检查
        ├── release-pages.yml   # 串行上架 / Yank / 前端部署流水线
        ├── revoke-fast.yml     # 紧急吊销快速通道
        └── renew-metadata.yml  # 2h/6h 合并续签与部署后实网探活
```

### 5.2 PR 检查与发布控制面

- **PR 检查流水线（`pr-check.yml`）**：
  - 严格仅使用 `pull_request` 和 `merge_group`，默认权限 `contents: read`，**零 secrets、零 OIDC、严禁 `pull_request_target` 检出或运行 PR head 代码**；所有检查逻辑代码取自受保护基线分支，把 PR 变更仅作为不可信输入数据读取。
  - 五阶段流水线与既有 `registry-v1.md` 第 2 节对齐：
    1. `validate`：校验仅改动 `submissions/<namespace>/` 内新建提单、JCS 编码、SemVer、命名空间所有权（核对提交者 GitHub 数字主体 ID 与 `policy/owners/` 登记公钥）、`ReleaseProposal` 的 `ML-DSA-65` 开发者签名与许可字段；
    2. `acquire`：按已签 `proposal.signed.source` 在限流与超限熔断下抓取预构建 ZIP（逐跳检验公共 HTTPS 与解析 IP，防 DNS rebinding/内网/环回访问）或按 `recipeId` 在无网容器内构建，核对精确长度与 `artifact.sha256`；
    3. `inspect`：解包核验（仅 store/deflate、禁 ZIP64/加密/路径穿越/嵌套 bundle/`assets/sui/`/`core` 或 `sui` 命名空间），逐文件算 SHA-256 并复核每单元 `archiveHash`、包内 `signature.json` 归属、四档写边投影及动态代码/远程 `import` 扫描；
    4. `compatibility`：校验浏览器声明包的单文件 ESM 边界、无 Node/Tauri 引用、兼容目标契约与元数据预算；
    5. `preview`：输出绑定精确 PR Head SHA 的结构化 Checks 摘要（ID、版本、发布者指纹、两种摘要、字节大小、依赖与权限 diff、风险等级提示）。
- **串行发布流水线（`release-pages.yml`）**：
  1. `verify-and-stage`（`contents: read`）：重新验证合并后的提交与提案字节；
  2. `sign-release`（仅 Protected Environment `release-signing`）：确认审核通过证据无误后，追加 `release` 角色 `ML-DSA-65` 签名；
  3. `archive-immutable`（`contents: write`）：将 `<sha256hex>.zip` 只增上传至 `ext-<id>-release`（幂等读回校验），并写入 `VersionBinding`、`UnitBinding` 至 `ledger-YYYY-MM`；
  4. `sign-catalog-and-assemble`（Protected Environment `catalog-signing`）：从公网在线水位与月度账本对账，增量生成索引/分片/详情，执行 Astro 双语构建与全量不可变只增保留门禁，签发更高序号 `head.json`；
  5. `deploy-pages`（`pages: write`、`id-token: write`，受全局并发组保护）：通过 `actions/deploy-pages` 原子上线；
  6. `probe-live`：实网跨 Origin 请求新上线的 `head.json`、`revocations.json`、新详情 JSON 与页面，核对状态码、摘要与 `ACAO: *`。

### 5.3 工程密码规则与外部平台能力台账

本工程**严禁在任何环节引入 RSA 或独立 ECC** 进行公钥加密、密钥交换或新签名：

| 密码学角色 / 链路 | 规定算法与配置 | 托管与实际能力边界（诚实登记） |
| --- | --- | --- |
| 开发者提案 & 包内签名 (`publisher`) | **`ML-DSA-65`**（1952B 公钥 / 3309B 签名，FIPS 204 纯签名、空上下文） | 开发者本地保管，拒绝新 `Ed25519` 进入商店（历史 `Ed25519` 仅由宿主原有信任链向后读取） |
| 在线发行 / 目录 / 吊销角色 (`release` / `catalog` / `revocation`) | 三把**彼此独立、严禁复用**的 **`ML-DSA-65`** 私钥（v1 阈值固定为 1） | **起步态**：分别存放在 `release-signing`、`catalog-signing`、`revocation-signing` 三个独立 GitHub Protected Environments（绑定 `main` 分支、指定工作流、高危角色设必需人工审批）。公开文档明确标注：**该起步态依赖 GitHub 仓库/组织管理员与 GitHub Actions 环境隔离边界，不宣称物理 HSM 隔离**；阶段 4 可无缝迁至自建隔离签名服务并经 Actions OIDC 调用 |
| 终极托底根 (`root`) | 3 把离线 **`SLH-DSA-SHA2-192s`**（48B 公钥 / 16224B 签名，FIPS 205），**2-of-3 阈值** | 私钥永不进入 GitHub 或 CI；专用于换钥、`retiredReleaseKeys` 登记与 `recoveryRevocations` 事故恢复 |
| 客户端浏览器验签 | 默认原生 WebCrypto；仅在原生抛出 `NotSupportedError` 时回退随可信宿主预置的 `@noble/post-quantum` | 2026-12-04 实测 Edge/Chromium 158 已原生通过 `ML-DSA-65`，而 `SLH-DSA-SHA2-192s` 报 `NotSupportedError`（核心明确返回 `CRYPTO_UNAVAILABLE`，待宿主 P2 兼容适配器接入）。绝不动态下载密码学代码或静默降级算法 |
| 传输与维护链路密钥交换 | 自建受控服务强制 TLS 1.3 **`X25519MLKEM768`**；自建 SSH 维护端点限定 **`mlkem768x25519-sha256`**（均保留 X25519 分量） | **外部平台能力缺口明确登记**：① GitHub Pages（Fastly）与 GitHub Releases CDN 的 TLS 握手组策略由 GitHub 平台托管，仓库主无法配置或强制拒绝传统密钥交换组；② GitHub Git/SSH 服务端算法与 Actions OIDC 令牌签名算法由 GitHub 平台决定。上述外部边界记录于审计基线；所有发行物内容真实性与完整性由应用层后量子双签独立保证 |

### 5.4 密码便捷性：统一 `weftale-shop` CLI 设计

让创作者与维护者无需手工拼装字节域或算法参数：
- `shop keygen [--root] --out <path>`：默认安全生成口令加密保存的 `ML-DSA-65` 开发者密钥（`--root` 生成 `SLH-DSA-SHA2-192s`），输出标准 `PublicKey` JSON 与 `sha256:` 指纹，并自动跑一组内置测试向量自检。
- `shop propose <zip> --repo <https-url> --commit <sha> --key <path> --category <cat> --host-range <range>`：自动解包校验 `pack.json`（对接 Weftale Author 工坊导出物）、计算 `artifact.sha256`、`bytes` 与全单元 `archiveHash`/权限投影、提示是否超出单包预算、生成规范 JCS `ReleaseProposal` JSON 并完成 `ML-DSA-65` 签名。
- `shop yank <id> --versions <v1,v2> --reason <text> --key <path>`：一键生成符合规范的撤架请求 `Submission`。
- `shop verify ...`：延续并增强既有 [`scripts/registry-check.mjs`](../scripts/registry-check.mjs)，支持标准 209 字节向量校准、本地离线根链核验、以及 `--dry-run-rotate` 根轮换演练（模拟旧根到新根阈值与下限检查，能力不足直接明确报错，绝不静默降级）。

---

## 6. Astro 7 中英双语商店前端设计（`zh-CN` / `en`）

### 6.1 路由结构、双语契约与构建策略

- **输出模式**：Astro 7（`7.4.x`）`output: 'static'`，与 `cybernova-homepage` 技术栈对齐；所有交互岛仅使用原生 TypeScript + [`src/protocol/index.mjs`](../src/protocol/index.mjs)，不引入重型客户端运行时框架。
- **双语路由**：
  - 完整输出 `/zh/...`（默认中文）与 `/en/...`（英文）两套对称静态页面（根目录 `/index.html` 按用户语言偏好与浏览器 `navigator.language` 引导跳转，同时保留无脚本 `<noscript>` 直达链接）；
  - 页面顶栏提供即时中英切换开关与当前路径保留；
  - **多语言内容原则**：商店界面文案、导航、四档名词、风险警告、权限名称、错误说明和审计标签均完整双语本地化；**扩展作者在 `Manifest` 中填写的 `name`、`summary`、`notice`、`yanked.reason` 保持作者原文字面输出**，不做自动机翻，避免扭曲授权或技术含义。
- **构建期预渲染与客户端实时验签协同**：
  - 构建期从已核验的当前快照为每个在架及保留历史行（含已撤架占位）的扩展 ID 预渲染独立静态详情页 `/zh/pkg/<id>/` 与 `/en/pkg/<id>/`（无 JS 状态下仍可完整阅读权限表、源码地址、Commit、公钥指纹和许可信息）。
  - 浏览器打开任意页面后，极轻客户端验证岛自动使用内嵌可信根指纹（`roots/<n>.json`）拉取并验签最新 `/v1/head.json` 与 `/v1/revocations.json`。一旦发现构建后新发布的吊销记录或目录更新，**立即在客户端界面标红拦截受影响版本并禁用安装入口**，不依赖重跑 SSG。

### 6.2 视觉系统与交互设计

严格沿用 [`weftale/DESIGN.md`](../../weftale/DESIGN.md) 定义的 **Weftale Primer Tactile Design System** 与 [`weftale/build/pages-ui.mjs`](../../weftale/build/pages-ui.mjs) 的视觉语言：
- **配色与质感**：四级画布分层（`canvas.inset` / `canvas.default` / `canvas.subtle` / `canvas.overlay`）、1px 结构边框、物理定向高光与按压微缩内陷反馈；支持浅色/深色主题切换与「质感模式 / 简约模式（`serious-mode`）」切换，遵循 `@media (prefers-reduced-motion: reduce)`；所有按钮与过滤胶囊保证 ≥44px 触控热区。
- **零信任审计卡片**：在扩展详情页采用与 Weftale 独立信任页同语系的冷轧金属卡片设计，等宽激光刻蚀风格展示 `sha256:` 指纹、版本绑定位与源码 Commit，绿色/红色徽章直观区分权限声明与高危写入项。
- **前端 `<meta>` CSP 边界**：由于 GitHub Pages 不下发 HTTP CSP 响应头，所有静态 HTML 均内置严格 `<meta http-equiv="Content-Security-Policy">`（`default-src 'self'`、`script-src 'self'`、`worker-src 'self'`、`connect-src 'self'`、`img-src 'self' data:`，禁用 `unsafe-eval` 与任何外链脚本/字体）。同时商店页不保存任何宿主秘钥或安装授权凭据。

### 6.3 核心页面职责

1. **首页（`/{zh,en}/`）**：
   - **实时信任状态横幅**：显示「当前验签通过 · 目录 #seq · 吊销 #seq · 根 vN」或明确告警「网络受限 / 未验签（仅浏览本地缓存）」，未通过实时验签时禁掉在线一键交接；
   - **四档扩展与载体过滤入口**：`数据包 / Datapack`、`资源包 / ResourcePack`、`插件 / Plugin`、`Mod`、`分发包 / Bundle` 及 `浏览器兼容 / Browser`、`桌面独占 / Desktop`；
   - **精选推荐卡片**：最多 12 张，取自 `CatalogIndex.featured`。
2. **目录与渐进搜索页（`/{zh,en}/browse/`）**：
   - 实现 `registry-v1` 查询语义：同组条件取并集（如多选类型/环境），跨组条件取交集，多标签全命中；
   - **Web Worker 纯前端搜索**：读取 `CatalogDirectory` 后按 ID 区间拉取 `CatalogPage`（每页 ≤128 KiB，按摘要在内存/会话内缓存复用），Worker 执行 Unicode NFKC 标准化、大小写折叠、中文双字片段与拉丁词切分，完整 ID 与名称前缀最高优。搜索进度实时显示「已检索 X / Y 分片」，读完全部分片前绝不报错“无结果”。
3. **扩展详情与审计页（`/{zh,en}/pkg/<id>/`）**：
   - **兼容与风险徽章**：清晰标注执行等级（`纯数据 Data`、`隔离翻译器 Isolated Codec`、`同 Realm 代码 · 高信任 Trusted Realm`）、适用环境与 `hostRange` 区间；
   - **密码学与来源审计卡**：展示发布者名称、`keyId` 完整指纹、双签状态、已签 `source`（源码仓地址、完整 Git Commit、构建方式 `prebuilt` 或 `recipeId`）、逐单元 `archiveHash` 与完整 `permissions`（`caps`、`registers`、`writes.hooks/intercepts/isolateProvides/invokes`、`flagNamespaces`、`persistence`）；
   - **版本时间线**：按 SemVer 降序排列，`listed` / `yanked`（含作者撤架理由） / `revoked`（匹配 `RevocationList` 时显示 `ruleId`、`reason`、`notice` 并锁死安装按钮）；
   - **跨端安装交接面板**：
     - 宿主地址选择器（默认 `https://weftale.cbnv.me`，支持本地保存自定义自建宿主 HTTPS Origin）；
     - 网页端入口：「在网页版 Weftale 中预览并安装」（`noopener` 跳转 `<host>/install#v=1&registry=weftale.official&id=<id>&version=<v>&manifestSha256=<sha256>`）与「下载已验签安装包（供宿主受管本地导入）」；
     - 桌面端入口：「在桌面端 Weftale 中打开」（`weftale://install?v=1&registry=weftale.official&id=<id>&version=<v>&manifestSha256=<sha256>`）。
4. **安全与透明中心（`/{zh,en}/trust/`）**：展示当前及历史 `roots/<n>.json`、三把离线 `SLH-DSA-SHA2-192s` 根指纹、退役发行密钥列表、全部生效中的吊销规则及本地 CLI 独立核验命令。
5. **开发者发布与本地校验页（`/{zh,en}/publish/`）**：提供从 Author 工坊导出后的提交指南，以及纯浏览器本地拖放校验工具（调用 `src/protocol/index.mjs` 现场校验 `proposal.json` 结构、预算与开发者签名，零数据上传）。

---

## 7. Weftale 宿主 P3 接入蓝图（跨端安装闭环）

> **强制前置条件**：本节描述的是待实施的 P3 宿主接入设计。任何对隔壁 `weftale` 仓库的新增接口与代码变更，**必须先按 [`weftale/AGENTS.md`](../../weftale/AGENTS.md) 流程在开发者本机私有设计文稿完成登记并取得设计授权，再进入编码实现**。

```mermaid
sequenceDiagram
    actor U as 用户
    participant S as 商店前端 (shop.weftale.cbnv.me)
    participant P as GitHub Pages (/v1/)
    participant R as GitHub Release (ext-&lt;id&gt;-release)
    participant H as Weftale 宿主外壳 / 协调器
    participant T as 独立信任源 / Native 存储
    participant K as KernelControl.loadManaged

    U->>S: 点击“安装”或下载目标版本
    S->>H: 跳转 #InstallIntent 或 deep link (无授权)
    H->>T: 转交安装意图 (校验 ID / SemVer / 摘要)
    T->>P: GET head.json · revocations.json · roots · 闭包 Manifest
    T->>T: P1 验签 + P2 adv-registry-v1 CAS 水位核对 + 闭包求解
    T->>U: 展示完整依赖闭包、权限 diff 与执行风险，请求本次确认

    alt Tauri 2 原生宿主
        U->>T: 确认本次安装/更新
        T->>R: Rust 原生白名单下载 &lt;sha256hex&gt;.zip
        T->>T: 核验长度、artifact.sha256 与全单元 archiveHash
    else 纯浏览器 Web 宿主 (无代理基线)
        S-->>U: 或从信任确认页点击 &lt;a href&gt; 下载 &lt;sha256hex&gt;.zip
        U->>T: 在信任确认页选入已下载 ZIP 并确认本次安装
        T->>T: 核验长度、artifact.sha256 与全单元 archiveHash
    end

    T->>H: 签发单次操作批准 + 获取 Web Locks 执行互斥
    alt 无法获取独占执行锁
        H-->>U: 仅保留已校验包，返回 ACTIVATION_DEFERRED 待干净启动
    else 持有独占执行互斥
        H->>H: P2 issueManaged(expectedFacts, lease) 生成一次性 permit
        H->>K: 按依赖拓扑序调用 loadManaged(bytes, permit)
        Note over K: 裁决返回 / 挂层 / 导入派发 / 首次 apply / 成功前均复核 lease
        K-->>H: 全部 LoadOutcome === loaded (任一失败逆序回滚)
        H->>T: 单事务比较安全代次并提交活动指针与 InstallReceipt
        H-->>U: 启用完成，或输出精确失败原因码
    end
```

### P3 关键技术约束

1. **只消费 `BootResult.registry`，不污染 Cordis**：由 `src/boot/main.ts` 装配的内置受信协调器独享 `registry.host` 与 `registry.issueManaged`，不注册进 `ctx`、全局对象或外壳普通扩展视图。
2. **严格执行互斥**：Browser 侧在副作用区段持有同一安装图的 Web Locks 并通知其他同源页签暂停；不支持安全的跨标签协调时只做暂存校验与提示延迟激活（`ACTIVATION_DEFERRED`），绝不以 IndexedDB 事务替代执行锁。
3. **运行态吊销巡检（仅约束商店托管安装图）**：启动恢复商店图与在线每 5 分钟/网络重连复验 `revocations.json`；命中运行中的 `trusted-realm` 代码单元时，将隔离标记写入独立信任源并提示/要求从干净外壳重启，同时保留帧内置单元与独立手动导入的原有离线契约。
4. **Native Registry 信任存储**：Tauri 在 `src-tauri/` 新增与个人 `TrustStoreData` 分离的 Native Registry 持久化与白名单 ZIP 下载器，沿用现有 `Callers::TrustFrame` 边界。

---

## 8. 分阶段实施路线与验收门槛

| 阶段 | 核心交付范围 | 可观察验收门槛 |
| --- | --- | --- |
| **阶段 0：审阅定稿与 P2 收尾** | 1. 审阅确认本文档及修订后的协议说明<br>2. 初始化 `weftale-extension-shop` 本地 Git 仓与分支规则规划<br>3. 补齐 P2 遗留的 Linux WebKitGTK 原生契约与双页面 IndexedDB 浏览器实测报告（`scripts/state-browser-server.mjs`） | 文档无未闭合矛盾；`npm test` 保持全绿；补齐两份真实浏览器验收记录 |
| **阶段 1：`weftale-shop` CLI 与 GitHub Pages 发布控制面** | 1. 落地 `src/cli/`（`keygen`、`propose`、`yank`、`verify`）<br>2. 落地 `submissions/`、`policy/`、`security/`、`trust/` 与 `CODEOWNERS`<br>3. 落地 `tools/pipeline/`（PR 检查、Release `ext-<id>-release` 幂等上传、`ledger-YYYY-MM` 月度账本、全量只增保留门禁）与四个 `.github/workflows/` | 用一个原创最小示例包实跑 PR 检查 → Protected Environments 双签 → `ext-<id>-release` 归档 → GitHub Pages 部署 → 跨 Origin `GET` 与快速吊销探活 |
| **阶段 2：Astro 7 中英双语商店前端** | 1. 落地 `site/`（Astro 7 + `zh`/`en` 双语路由 + Primer Tactile 视觉）<br>2. 落地 Web Worker 渐进搜索、客户端 `src/protocol/index.mjs` 实时验签、`/pkg/<id>` 审计与交接面板、`/trust` 与 `/publish` 本地校验器 | Chromium / Firefox / WebKit 三引擎完成双语切换、离线/无脚本可读、Worker 搜索、实时验签与新吊销阻断安装按钮验收 |
| **阶段 3：Weftale 宿主 P3 端到端安装闭环** | （先完成本机私有设计文稿登记并获授权）<br>1. 独立信任源接入 `adv-registry-v1` + 闭包获取 + 本次批准 UI + 本地 ZIP 绑定导入<br>2. Tauri Rust 原生下载器与 Native Registry 存储<br>3. `/install#...`、`postMessage`、`weftale://` 入口、依赖图事务、Web Locks 互斥与运行态吊销巡检 | Web 双源完成“元数据直验 + Release 下载后受管导入”、Tauri 完成“一键直装”、多包失败回滚、吊销停用隔离与断网重启恢复端到端实测 |
| **阶段 4：按需安全加固与带宽扩展** | 1. 若需撤离 GitHub Environments 在线私钥，对接自建隔离签名服务（Actions OIDC + TLS `X25519MLKEM768`）<br>2. 若需让纯浏览器也实现 Tier 1/大包一键直装，在 `shop.weftale.cbnv.me/v1/blobs/sha256/<hex>.zip` 接入带 `ACAO: *` 与零重定向的边缘镜像或 R2 | 零修改历史包签名下完成签名服务或镜像源平滑切换与回归探活 |
