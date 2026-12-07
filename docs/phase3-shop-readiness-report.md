# 阶段 3 商店侧就绪、多引擎 Firefox 实测与全链路干跑报告

> **日期**：2026-12-06（2026-12-07 同步深链兼容、四端原生端实测与干净工作树发布基线）  
> **状态**：**商店侧纯 P3 安装器原语（`src/installer/`）、Mozilla Firefox 161 + Linux WebKitGTK MiniBrowser 2.52.6 + Edge/Chromium 158 三引擎实测、`weftale` 主仓 P3 四端真实原生端验收（Linux WebKitGTK / Android 14 System WebView / Windows 11 NTFS + WebView2 / macOS 15.8.3 WKWebView + 原生 `src-tauri` 构建与 IPC 冒烟）、干净工作树 `build:release` 与非 `debug-channel` 原生编译、以及生产上线全流程干跑均已通过**（仅余真实 GitHub Pages / Environments 仓库初始化、离线 2-of-3 根仪式及公网联调待外部人工操作）。

---

## 1. 商店侧纯粹 P3 安装器核心（[`src/installer/`](../src/installer/index.mjs)）

为未来 [`weftale`](../../weftale/README.md) 宿主在私有设计文稿完成登记授权后的 P3 接线准备标准、零第三方依赖、零 `node:*`/DOM 耦合的纯 ESM 核心（新增 Root 导出 [`./installer`](../package.json) 与严格契约 [`src/installer/index.d.mts`](../src/installer/index.d.mts)）：

| 模块 | 职责与安全护栏 |
| --- | --- |
| [`src/installer/intent.mjs`](../src/installer/intent.mjs) | `parseInstallIntentUrl` 严格解析 HTTPS `#InstallIntent`（`/install#...`）与桌面 `weftale://install?...` 深链（≤2048 B、兼容现代 WHATWG `hostname === 'install'` 与 Chromium `< 130` 透明非特殊协议 `hostname === ''` + `pathname === '//install'` / `'//install/'`，显式拒收端口 `!parsed.port`、重复键/未知参数/凭据/fragment/控制字符与 `weftale:///install`）；`createChallengeBroker` 签发独立 128 位随机 `requestId` + `challenge`，60 秒过期、单次消费防重放，严格验证 `origin` 与窗口句柄（不构成安装授权） |
| [`src/installer/revocation.mjs`](../src/installer/revocation.mjs) | 统一复用于前端与安装器的 5 类 `RevocationSelector` 匹配与最高执行等级推导；`evaluateRuntimeRevocations` 巡检全部活动 `InstallReceipt` 图，命中运行中 `trusted-realm` 代码时标定 `requiresCleanRestart = true` 要求干净外壳重启 |
| [`src/installer/closure.mjs`](../src/installer/closure.mjs) | 目录二分定位 [`findCatalogPageForId`](../src/installer/closure.mjs)、头/吊销/索引/分页/详情/依赖闭包 `resolveInstallClosure`：强校验 `Manifest` 双签（含 `retiredReleaseKeys`）、环境兼容、`hostRange`、必选吊销阻断 `REVOKED`、可选冲突/吊销安全降级剔除、`≤16` 层、`≤128` 包、跨包重复单元 ID 拒止 `DEPENDENCY_CONFLICT` 及拓扑卸载/装载排序 |
| [`src/installer/permissions.mjs`](../src/installer/permissions.mjs) | `summarizeClosurePermissions` 生成规范 sorted 摘要，`computeGrantedPermissionsDigest` 计算 `grantedPermissionsSha256`，`diffClosurePermissions` 输出 `caps` / `registers` / `writes.*` / `flagNamespaces` / `persistence` / 发布者变更与执行等级升权 Diff |
| [`src/installer/transaction.mjs`](../src/installer/transaction.mjs) | `createOperationApproval` 强绑定坐标、闭包、权限摘要与安全代次且单次消费；`executeManagedActivation` 在获取独占互斥（缺失时安全退回 `ACTIVATION_DEFERRED`）后按依赖拓扑顺序验包、执行 `loadManaged` 前/中/提交前安全复核、任意单元失败逆序回滚并安全恢复旧版；`planUninstall` 拒绝破坏仍被依赖的根（除非用户确认 `cascadeApproved`），安全计算零引用可回收 ZIP 摘要 |

同步完成客户端嵌入桥接线与逻辑去重：
- [`site/src/scripts/pkg-handoff.ts`](../site/src/scripts/pkg-handoff.ts) 接入同宿主 `origin === currentHost` 的单次 `postMessage` challenge 交接与 `install-result` 公开状态反馈；
- [`site/src/lib/revocation-match.mjs`](../site/src/lib/revocation-match.mjs) 直接复导出 `src/installer/revocation.mjs`，消除前后端双份匹配逻辑。

---

## 2. 多引擎真实浏览器验证（Mozilla Firefox 161.0.1 WebDriver BiDi）

新增零第三方依赖端到端脚本 [`scripts/run-site-firefox-verify.mjs`](../scripts/run-site-firefox-verify.mjs)，直接通过 Node 26 `WebSocket` 经 WebDriver BiDi 驱动本机 `/usr/bin/firefox` 实测站点产物：

- **实证密码学发现（不夸大）**：Firefox **161.0.1**（`Mozilla/5.0 (X11; Linux x86_64; rv:161.0) Gecko/20100101 Firefox/161.0`）当前原生 WebCrypto 尚不支持 `ML-DSA-65`，触发 `NotSupportedError` → 协议层诚实返回 `CRYPTO_UNAVAILABLE`。
- **实测全部通过行为**：
  1. 首页 `#live-trust-bar` 主动显现 `原生 ML-DSA-65 验签不可用，仅显示静态缓存`；详情页自动锁定网页 `#InstallIntent` 与桌面 `weftale://` 一键安装按钮（`aria-disabled="true"` 且移除 `href`），绝不静默降级或伪装已验签；
  2. `/zh/publish/` 离线校验工具如实报告结构合规同时以 `CRYPTO_UNAVAILABLE` 显式标定验签受限；
  3. 跨页主题与 `serious-mode` 持久化、中英保路径切换、同源模块 Web Worker（`worker-src 'self'`）中文双字/跨组过滤全部通过；
  4. 首测暴露 Gecko CSS Grid 隐式最小宽度导致的 `/zh/trust/` 390px 横向溢出后，已在 [`site/src/styles/global.css`](../site/src/styles/global.css) 补充 `grid-template-columns: minmax(0, 1fr)` 与 `min-width: 0` 约束，复测全 5 类页面均零横向溢出、零控制台报错、零 CSP 违规。

---

## 3. 生产首次上线全生命周期干跑与运维手册

- **干跑预演脚本（[`scripts/run-release-dry-run.mjs`](../scripts/run-release-dry-run.mjs)）**：完全在隔离临时目录内无私钥残留地实跑完整生产周期：
  1. `weftale-shop keygen` 生成 3 把离线 `SLH-DSA-SHA2-192s` 根密钥、3 把角色隔离 `ML-DSA-65` 在线密钥与开发者密钥（AES-256-CBC 口令加密 PEM）；
  2. `weftale-shop root init` 签发 `Root v1`（2-of-3）；
  3. 原创最小 datapack 经 `inspect-zip` -> `propose` -> `runPrCheck`；
  4. 单环境隔离私钥逐段运行 `ci-stage.mjs`（`sign-release` -> `sign-revocation` -> `sign-catalog`）；
  5. **纯生产模式构建 Astro 静态前端**（不开启 `SHOP_DEMO_MODE`，确认无演示横幅）并经 `merge-site` 生成 `.nojekyll`、`CNAME` 与确定性 `site-bundle-<sha256>.json.gz`；
  6. 启动本地实网等价 HTTP 服务端并跑通 [`probe-live.mjs`](../tools/pipeline/probe-live.mjs)（`headSeq=1, revSeq=1, listedCount=1`）；
  7. 模拟紧急 `fast-revoke`：从 `site-bundle` 在空工作区完整还原 Astro HTML + `CNAME` + `.nojekyll`，重签 `revocations.json`（`revSeq=2`）并再次通过 `probe-live.mjs`。
- **运维上线手册（[`docs/launch-runbook.md`](launch-runbook.md)）**：完整记录离线根仪式、三个 GitHub Protected Environments、Release Rulesets（禁仓库级 Immutable Releases）、Pages 自定义域、`probe-live` 探活与根轮换 SOP；顺便按 [`weftale-shop`](../src/cli/weftale-shop.mjs) 与 [`pr-validate.mjs`](../tools/pipeline/pr-validate.mjs) 实测反馈对齐修正了 `submissions/<namespace>/<request-id>.json`、`githubId` 与 `--root-pubs`/`--root-keys`/`--days` 文档说明。

---

## 4. 三引擎兼容加固与 `weftale` 宿主 P3 四端实机验收（2026-12-06 — 2026-12-07）

1. **WebKit `raw-public` 兼容、Chromium `< 130` 深链对齐与单元测试（[`src/protocol/verify.mjs`](../src/protocol/verify.mjs)、[`src/installer/intent.mjs`](../src/installer/intent.mjs)、[`test/verification.test.mjs`](../test/verification.test.mjs)、[`test/installer.test.mjs`](../test/installer.test.mjs)）**：
   - 在真实 Linux WebKitGTK 实测中定位到 WebKit WebCrypto 的 WebIDL `KeyFormat` 枚举尚不含 `'raw-public'`，`subtle.importKey('raw-public', ...)` 会在算法查表前直接抛出 `TypeError` 而误报 `SIGNATURE_INVALID`；已将该路径修正为在遇到 `'raw-public'` `TypeError` 时以标准 `'raw'` 格式执行二次探测，且仅当二次探测明确返回 `NotSupportedError` 时才确认为引擎不支持并回退至 `verifyFallback`（无回退时诚实返回 `CRYPTO_UNAVAILABLE`），`DataError`、`OperationError`、通用 `TypeError` 与 `verify() === false` 仍一律严格拒止。
   - 在实机 Android 14（Chromium 113 WebView）契约测试中发现 Chromium `< 130` 对非特殊协议 `weftale://install?...` 解析为 `hostname === ''` 与 `pathname === '//install'` / `'//install/'`，已同步更新 [`src/installer/intent.mjs`](../src/installer/intent.mjs) `parseInstallIntentUrl` 兼容双形态并显式拒收端口（`!parsed.port`），在 [`test/installer.test.mjs`](../test/installer.test.mjs) 增补正反向与 Chromium `< 130` 模拟用例。
   - 全量 `npm test` 通过 **165/165** 项（13 套件，0 失败），`npm run shop -- verify --self-test` 通过。
2. **三引擎实测闭环（Chromium/Edge 158 + Firefox 161 + Linux WebKitGTK MiniBrowser 2.52.6）**：
   - 新增零依赖脚本 [`scripts/run-site-webkit-verify.mjs`](../scripts/run-site-webkit-verify.mjs) 驱动本机 `WebKitWebDriver` + `MiniBrowser 2.52.6`（`Mozilla/5.0 (X11; Ubuntu; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/60.5 Safari/605.1.15`）：
     - 实测确认 `nativeMlDsaSupported: false`（`#live-trust-bar` 严格进入 `crypto-unavailable`、`errorCode: "CRYPTO_UNAVAILABLE"`）；
     - 详情页自动锁定网页 `#InstallIntent` 与桌面 `weftale://` 安装按钮（`aria-disabled="true"` 且移除 `href`）；
     - `/zh/publish/` 校验器对合成提单精确判定 `CRYPTO_UNAVAILABLE`（JCS/Schema/Policy 通过、签名标定不可用）；
     - 主题与 `serious-mode` 持久化、中英保路径切换、Web Worker 中文双字与多条件过滤通过；GTK 窗口窄屏受边框最小宽度约束为 `innerWidth = 447`，全 5 类页面实测 `scrollWidth === 447`（零横向溢出）。
   - 同轮复跑 [`scripts/run-site-firefox-verify.mjs`](../scripts/run-site-firefox-verify.mjs)（`Firefox/161.0`，`CRYPTO_UNAVAILABLE` fail-closed）、[`scripts/run-site-browser-verify.mjs`](../scripts/run-site-browser-verify.mjs)（`HeadlessChrome/158.0.0.0 Edg/158.0.0.0`，原生 `ML-DSA-65` 实时验签、动态吊销拦截、`VERIFIED`/`BLOCKED` 与移动端零溢出）及 [`scripts/run-release-dry-run.mjs`](../scripts/run-release-dry-run.mjs)（生产全量发布 + `fast-revoke` 还原 Astro 产物）全部通过。
3. **`weftale` 宿主 P3 四端跨平台实机验收进度**：
   - **Linux 主机与 WebKitGTK 原生端**：`pnpm test --maxWorkers=2`（Node + Web Chromium）319 文件通过 / 11 跳过（2,915 项通过 / 203 跳过 / 0 失败）、Rust `cargo test --features debug-channel --lib` 73 通过 / 0 失败、真实 Linux WebKitGTK `smoke` 57/57 通过、`contract` 1,157 通过 / 19 跳过 / 0 失败、`--mode registry` 4 阶段实机 E2E 全通过；
   - **Android 14 模拟器 System WebView**（`API 34`、`com.google.android.webview` `113.0.5672.136`）：`tauri-smoke.js` 46/46 通过，P3 原生契约 55 通过 / 2 跳过（缺失 `SharedArrayBuffer`）/ 0 失败；
   - **Windows 11 原生端**：NTFS 原生 Rust 单元测试 70/70 通过；交互桌面 WebView2（`Edg/158.0.4370.61`）下 `tauri-smoke.js` 46/46 通过，P3 原生契约 55 通过 / 2 跳过（缺失 `SharedArrayBuffer`）/ 0 失败；
   - **macOS 15.8.3 (`24H241`, `x86_64`) 原生端**：已在 `macOS-Sequoia` 安装 `rustc 1.100.1` / `cargo 1.100.1`，离线运行 `src-tauri` Rust `--lib` 单元测试 73/73 通过，成功编译 `debug-channel` `Mach-O 64-bit executable x86_64` 二进制（68 MiB），在 `cybernova` Aqua 会话完成双阶段实时 Tauri IPC 冒烟（冷启动握手 `ready` 及 `weftale://install` 经 `host.registry.launch.take` → `host.registry.meta.fetch` 回环请求 `GET /v1/head.json`），且在真实 `WKWebView`（`AppleWebKit/605.1.15`）下 P3 原生契约 55 通过 / 2 跳过（缺失 `SharedArrayBuffer`）/ 0 失败；
   - **干净工作树发布基线**：`weftale` 提交后干净工作树执行 `pnpm run build:release` 生成 `release` 产物（`buildId: 2026.12.07-d68e4736`、`manifestHash: sha256:9693b1057de322c3bce3738be4f28ab0e64061ca7901e8d041c2448ee59dbbdd`、15 根插件），非 `debug-channel` `cargo test --lib` 72/72 通过，`cargo build --release --bins` 编译 `tauri-adv-framework`（42 MiB）成功，`dist/` 与 release 二进制均通过 `scan:release` 扫描（未检出调试标记）。

---

## 5. 仍待仓外/后续阶段完成的工作

1. **仓外 GitHub 实仓配置与首次线上部署**：人类管理员配置远端仓、Protected Environments secrets、离线 2-of-3 根仪式与域名 DNS 后首次运行 `release-pages.yml` 与 `probe-live.mjs`，并随公网环境完成线上联调（详见 [`docs/launch-runbook.md`](launch-runbook.md)）。
