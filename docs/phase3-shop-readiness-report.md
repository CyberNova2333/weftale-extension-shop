# 阶段 3 商店侧就绪、多引擎 Firefox 实测与全链路干跑报告

> **日期**：2026-12-06  
> **状态**：**商店侧纯 P3 安装器原语（`src/installer/`）、Mozilla Firefox 161 多引擎实测与生产上线全流程干跑已完成**（`weftale` 主仓仍保持只读零改动；Linux WebKit 引擎实测与真实 GitHub Pages 部署仍待外部环境/人工操作）。

---

## 1. 商店侧纯粹 P3 安装器核心（[`src/installer/`](../src/installer/index.mjs)）

为未来 [`weftale`](../../weftale/README.md) 宿主在私有设计文稿完成登记授权后的 P3 接线准备标准、零第三方依赖、零 `node:*`/DOM 耦合的纯 ESM 核心（新增 Root 导出 [`./installer`](../package.json) 与严格契约 [`src/installer/index.d.mts`](../src/installer/index.d.mts)）：

| 模块 | 职责与安全护栏 |
| --- | --- |
| [`src/installer/intent.mjs`](../src/installer/intent.mjs) | `parseInstallIntentUrl` 严格解析 HTTPS `#InstallIntent`（`/install#...`）与桌面 `weftale://install?...` 深链（≤2048 B、拒绝重复键/未知参数/凭据/控制字符）；`createChallengeBroker` 签发独立 128 位随机 `requestId` + `challenge`，60 秒过期、单次消费防重放，严格验证 `origin` 与窗口句柄（不构成安装授权） |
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

## 4. 仍待仓外/后续阶段完成的工作

1. **Linux WebKit 引擎跨端浏览器实测**（当前环境仅安装 Edge/Chromium 158 与 Firefox 161）；
2. **仓外 GitHub 实仓配置与首次线上部署**：人类管理员配置远端仓、Protected Environments secrets 与域名 DNS 后首次运行 `release-pages.yml` 与 `probe-live.mjs`（本地 Git 初始化与首次 SSH 签名提交已在本阶段完成，详见 [`docs/launch-runbook.md`](launch-runbook.md)）；
3. **Weftale 宿主 P3 闭环接线**：设计接口登记草案已写至 [`docs/p3-host-integration-spec.md`](p3-host-integration-spec.md)，下一步可按该规格将 [`src/installer/`](../src/installer/index.mjs) 接入 `weftale` 独立信任源持久化、Tauri Rust 原生 ZIP 下载器与 `KernelControl.loadManaged`。
