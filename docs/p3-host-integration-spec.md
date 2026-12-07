# Weftale 宿主阶段 3 接入设计与私有文稿登记草案

> **文档性质**：面向隔壁 [`weftale`](../../weftale/README.md) 主仓库 P3 阶段跨端安装闭环的接口登记草案与实现规格说明。  
> **前置约定**：遵循 [`weftale/AGENTS.md`](../../weftale/AGENTS.md) 规则，本文件仅在 [`weftale-extension-shop`](../README.md) 侧以只读核对既有源码后的成果落盘，**未直接改动 `weftale` 仓库源码**；待开发者将第 1 节接口条目划改登记进本机私有设计文稿后，即可严格按本规格逐层编码接线。

---

## 1. 拟划改登记进私有设计文稿的 P3 接口条目

对照 `weftale` 既有 P2 基线（[`src/boot/main.ts`](../../weftale/src/boot/main.ts)、[`src/boot/managed-load.ts`](../../weftale/src/boot/managed-load.ts)、[`src/host/shared/registry-context.ts`](../../weftale/src/host/shared/registry-context.ts)、[`src/host/shared/trust-frame.ts`](../../weftale/src/host/shared/trust-frame.ts)、[`src/trust/page.ts`](../../weftale/src/trust/page.ts)、[`build/web-origins.ts`](../../weftale/build/web-origins.ts)、[`src-tauri/src/routes.rs`](../../weftale/src-tauri/src/routes.rs)）：

| 文稿对应章节点 | P2 既有边界 | P3 拟新增/扩展约定 |
| --- | --- | --- |
| **§15.3 P2 → P3 宿主边界** | `boot` 仅装配并对外返回冻结 `BootResult.registry`（`host` 与 `issueManaged`）；不接 URL、窗口消息、闭包求解或完整安装事务 | 在 `src/boot/main.ts` 装配内部协调器 `createRegistryCoordinator(bootResult, shellOrigin, trust)`，仅由内置接收入口调用；绝不注入 `ctx`、全局变量或扩展可替换实现位。 |
| **§16.10 独立信任源 (`trust-frame` / `src/trust/`)** | 仅处理个人出版物批准/撤销（`TrustStoreData`）与凭据保险库 `online.*`；IndexedDB 个人库与 Native `trust_store.rs` 分开存储 | 新增物理隔离的 `registry.*` 状态域：Web 端复用 [`weftale/build/web-origins.ts`](../../weftale/build/web-origins.ts) 既有 `trustCsp`（已含 `connect-src 'self' https:`），以简单 CORS `GET` 拉取 `shop.weftale.cbnv.me/v1/` 并在独立库 `adv-registry-v1` 持久化；Tauri 端走独立 `host.registry.*` 原生路由读写 `registry-state.json`，绝不污染 `TrustStoreData`。 |
| **TBD 3 / `routes.rs`（Tauri 白名单）** | 无 Registry 原生存储与远端 ZIP 下载路由（`Callers::TrustFrame` 仅有 `host.trust.*` 与 `host.online.*`） | 在 `src-tauri/src/routes.rs` 新增 5 条 **仅限 `Callers::TrustFrame`、`Channel::Release`** 的命令（见第 3 节），复用既有来源核验与随机口令校验；不新增 Tauri 核心插件能力。 |
| **TBD 16 双源与商店第三独立 Origin** | `shellCsp` 固定 `connect-src 'self'`；`trustCsp` 允许 `https:` 与 `frame-ancestors ${origins.shell}` | `https://shop.weftale.cbnv.me` 保持为**完全独立第三公开源**，不持有任何安装授权或宿主持钥。外壳 CSP 无需放宽。 |
| **离线与运行态隔离契约** | 手动导入与 16 个构建期冻结 RPM 离线运行语义不变 | **不改变框架内置单元与独立手动导入流程**；仅对**商店托管的 `InstallReceipt` 安装图**执行：启动与每 5 分钟 / `online` 事件重核 `revocations.json`，到期暂停或命中运行中 `trusted-realm` 单元时向独立信任源写隔离标记并要求从干净外壳重启。 |

---

## 2. 模块落点与跨端时序职责

### 2.1 `weftale` 外壳协调器（建议 `src/boot/registry-coordinator.ts`）

直接消费本仓零依赖导出 [`@weftale-shop/installer`](../src/installer/index.mjs) 中的 `parseInstallIntentUrl`、`createChallengeBroker`、`executeManagedActivation`、`planUninstall` 与 `evaluateRuntimeRevocations`：

1. **三类非特权安装入口（均仅传递只读 `InstallIntent`，零授权）**：
   - **Web `#InstallIntent`**：启动或路由进入 `/install#...` 时调用 `parseInstallIntentUrl(location.href)`，验证后**立即调用 `history.replaceState(null, '', '/install')` 清除 fragment**；
   - **桌面 `weftale://install?...` 深链**：原生启动参数/单实例唤醒事件原样转发给 Coordinator，经同一 `parseInstallIntentUrl` 解析并强制打开独立信任源确认界面；
   - **可选嵌套 `postMessage` challenge**：持有嵌入或弹窗 `Window` 句柄时，通过 `createChallengeBroker({ allowedOrigin: 'https://shop.weftale.cbnv.me' })` 签发独立 128 位随机 `requestId` + `challenge`（60 秒单次有效），收到回复且验签通过后只向 `TrustFrame` 转交 `InstallIntent`（并按阶段回发 `InstallResultMessage`）。
2. **独占执行互斥（不以 IndexedDB CAS 替代执行锁）**：
   - Browser 侧：副作用期间调用 `navigator.locks.request('weftale-registry-graph', { ifAvailable: true }, ...)` 并经 `BroadcastChannel` 通知同源其余标签页暂停候选激活；**浏览器不支持 Web Locks 或获取不到锁时**，仅完成 ZIP 暂存校验与候选题交，返回 `ACTIVATION_DEFERRED`，延至单一干净启动 contexts 时再激活。
   - Tauri 侧：由单进程 `HostState` 持原生全局安装互斥锁，同构调用 `executeManagedActivation`。
3. **一次性 `issueManaged(expectedFacts, lease)` 绑定**：
   - 外壳不得信任列表页自报权限；由 Coordinator 从已验证 `Manifest` 构造 `expectedFacts`，在用户裁决返回后生成一次性 `permit` 与同步/异步安全复核 `lease`，逐依赖拓扑序调用 `KernelControl.loadManaged(bytes, permit)`；任一单元未返回 `'loaded'` 即逆序卸载并尝试安全恢复旧版闭包。

### 2.2 `weftale` 独立信任源（建议 `src/trust/registry-vault.ts` + 扩展 `src/trust/page.ts`）

运行于 `https://trust.weftale.cbnv.me`（Web）或 `trust://localhost`（Tauri），直接复用本仓 [`src/protocol/index.mjs`](../src/protocol/index.mjs)、[`src/state/controller.mjs`](../src/state/controller.mjs)、[`src/storage/indexeddb.mjs`](../src/storage/indexeddb.mjs) 与 [`src/installer/`](../src/installer/index.mjs)：

1. **密码学适配（遵守 `weftale/AGENTS.md` 依赖清单，不新增第三方库）**：
   - 构造 `verifyFallback` 调用主仓已核准依赖 `@noble/post-quantum 0.7.1`（覆盖 `ML-DSA-65` 与 `SLH-DSA-SHA2-192s`），注入 [`BootResult.registry.host.verifyFallback`](../../weftale/src/host/shared/registry-context.ts)；原生 WebCrypto 仅当返回 `NotSupportedError` 时回退。
2. **纯浏览器无代理基线的 ZIP 取得路径**：
   - `head.json`、`revocations.json`、`roots/<n>.json` 与 `objects/sha256/<hex>.json` 全部通过简单 CORS `GET`（`mode: 'cors'`, `credentials: 'omit'`, `redirect: 'error'`，禁自定义预检头）直接拉取验证；
   - 因当前方案 GitHub Release 资产域做 `302` 重定向且无 `Access-Control-Allow-Origin: *`，**纯浏览器托管用户**在信任页展示完整权限 Diff 与摘要的同时提供单插件 Release 直链 `<a href="https://github.com/CyberNova2333/weftale-extension-shop/releases/download/ext-<id>-release/<sha256hex>.zip">`，用户下载后通过信任页本地文件选择器选入 ZIP，由信任页在首个 `await` 前复制并核验准确长度、`artifact.sha256` 及全单元 `archiveHash`，通过并点击本次确认按钮后方可将只读字节经 `MessageChannel` 交给 Coordinator；
   - （若未来阶段 4 在 `shop.weftale.cbnv.me/v1/blobs/sha256/<hex>.zip` 挂载零重定向 `ACAO: *` 只读镜像，信任页优先走 CORS `fetch` 并保留本文件选择降级入口。）
3. **Trust Page 专用 MessageChannel RPC（扩展 `src/trust/page.ts`）**：
   - 新增 `registry.inspectIntent`、`registry.confirmOperation`、`registry.stageBlob`、`registry.commitReceipt`、`registry.checkRuntimeRevocations`、`registry.planUninstall`、`registry.commitUninstall`。
   - **安全铁律**：`registry.confirmOperation` 的批准状态只能在 `TrustFrame` 页面内部真实 UI 点击回调后生成；主外壳或扩展发来的任何消息都不能绕过用户本次裁决。

---

## 3. Tauri Rust 侧新增白名单路由与持久化（建议 `src-tauri/src/registry_store.rs`）

全部新增路由强制 `callers: Callers::TrustFrame` 与 `channel: Channel::Release`，与个人 `trust_store.rs` 使用独立数据目录/文件：

| 路由名 | 输入参数 | 安全约束与行为 |
| --- | --- | --- |
| `host.registry.state.load` | 无 | 读取应用数据目录 `registry-state.json`（与 `trust.json` 隔离）；遵循 `fsguard::no_follow` 与长度上限检查（`16 MiB`），不存在返回 `null` |
| `host.registry.state.cas` | `{ expected, next }` | 同 [`trust_store.rs`](../../weftale/src-tauri/src/trust_store.rs) 持有进程文件锁，比对 `current == expected`（规范 CAS），先写入随机独占 `.tmp` 并 `sync_all` 后原子重命名；校验 `format == 1` |
| `host.registry.blob.download` | `{ id, sha256, expectedBytes }` | 校验 `sha256` 与 ID 格式后构造官方 URL `https://github.com/<owner>/<repo>/releases/download/ext-<id>-release/<hex>.zip`；使用**手工逐跳重定向域名白名单校验**（仅放行 `github.com` 与 GitHub 官方资产 CDN 域名，拒非 HTTPS、拒凭据、拒私网/回环），流式限流接收精确 `expectedBytes`，实时计算 SHA-256 严格等于 `sha256` 后落盘至 `registry-blobs/<hex>.zip` |
| `host.registry.blob.read` | `{ sha256 }` | 仅认 64 位小写 hex 句柄（拒绝路径参数），校验实际文件哈希与内容寻址文件名一致后返回字节供信任页送交 `loadManaged` |
| `host.registry.blob.gc` | `{ keepSha256s }` | 仅清理不在 `keepSha256s` 保留集合内的零引用 `registry-blobs/*.zip`；绝不触碰 `saves/` 与用户存档目录 |

---

## 4. 四层跨端契约验收矩阵（对应阶段 3 上线门槛）

| 验收层 | 必测用例（与 [`docs/registry-v1.md`](registry-v1.md) 首版 10 条验收条件一一对齐） |
| --- | --- |
| **1. Node / 商店单元与集成** | 已完成于 [`test/installer.test.mjs`](../test/installer.test.mjs)（意图校验、128 位 challenge、闭包 DAG/降级/冲突、权限 Diff、单次批准、锁降级 `ACTIVATION_DEFERRED`、失败回滚、卸载反向依赖与 `trusted-realm` 运行态停用）。 |
| **2. Web 双源（Chromium / Firefox）** | 独立信任源加载 `adv-registry-v1` IndexedDB + 闭包求解 + 下载后受管本地 ZIP 校验装载；多标签页 Web Locks 竞争与安全代次冲突；改高一权限/新增依赖后原批准失效；`trusted-realm` 未勾选独立批准返回 `TRUSTED_REALM_REQUIRED`。 |
| **3. Tauri Rust 单元测试** | `host.registry.state.cas` 并发冲突返回 `false`；`blob.download` 拒绝非白名单跳转域名/错误长度/错 SHA-256 并自动清理临时文件；`Callers::Shell` 调用 `host.registry.*` 返回与未注册命令逐字相同的拒绝响应。 |
| **4. Linux WebKitGTK 原生真机契约** | 实测 `weftale://install?...` 深链唤起 → 独立信任源确认 → Rust 原生下载 `<sha256hex>.zip` → `loadManaged` 成功激活 → 重启离线恢复（含根目录断网验证与运行态新增 `revocations.json` 触发 `requiresCleanRestart` 隔离退出）。 |
