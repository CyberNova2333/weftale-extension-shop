# P2 宿主接入与 Registry 状态层实施记录

日期：2026-12-04（北京时间）。

## 当前结论

**P2 核心实现已落地，当前状态：测试中。** 受管装载入口、宿主可信发行版本、PQ 兼容验签绑定、Registry 独立状态控制器及 IndexedDB 完整状态 CAS 已有实现和专项测试。网页侧 P2 契约通过；Tauri Rust 原生单元测试通过。Linux WebKitGTK 真实宿主契约尚未完成：项目现有 runner 需要 Playwright MCP 打开测试页，但当前 AgentDock 的 Playwright MCP 无法启动（缺少 `@playwright/mcp/cli.js`），故没有把等待中的原生契约计为通过。

本阶段不等于商店可供用户安装扩展。商店 UI、发布控制面、生产跨 Origin 安装桥、Native Registry 信任存储、安装图事务与运行态停用仍是后续阶段。

## 实施范围

### 主框架 `weftale`

- `build/framework-version.ts`、`src/shared/framework-version.ts`：从既有 Tauri 发行版本读取 SemVer，并核对 Cargo package version；构建身份不由 Git SHA 或 RPM buildId 冒充。
- `src/boot/main.ts`、`src/host/shared/registry-context.ts`：boot 固定宿主环境与发行版本，创建冻结的 RegistryHostContext；PQ 兼容验签只接受 ML-DSA-65 与 SLH-DSA-SHA2-192s，沿用既有签名字节实现。
- `src/shared/managed-load.ts`、`src/boot/managed-load.ts`：定义受管 ZIP 事实与 lease；私有 WeakMap 一次性许可在异步等待前消费，不能由 JSON、URL 或窗口消息伪造。
- `src/core/kernel/loader.ts`：新增受管装载路径，实际解析 ZIP 并核对全部子单元事实；在用户裁决、挂层、导入派发、首次 apply 和成功发布前复核。普通手动装载保持原语义。
- `src/host/web/backend.ts`、`src/host/tauri/backend.ts`：受信后端在动态 import 派发前同步复核；Tauri 暂存失败时等待原生清理。
- `src-tauri/src/routes.rs`：增加受握手、来源和 Shell 调用口令保护的 `host.module.discard`，只撤销本机暂存模块，不接受任意文件路径。
- 测试：`test/contract/managed-load.test.ts`、`test/contract/registry-host-context.test.ts`、`test/unit/framework-version.test.ts` 及原生路由单元测试。

### 扩展商店 `weftale-extension-shop`

- `src/state/state.mjs`：完整状态结构、深冻结快照、JCS 比较文本、恢复标记与水位不变量。
- `src/state/recovery.mjs`：恢复吊销基线专用验证；允许存档过期，但恢复材料不构成在线就绪证明。
- `src/state/controller.mjs`：根链、目录、吊销、恢复、时钟高水位及有界 CAS 重试。
- `src/storage/indexeddb.mjs`：真实 IndexedDB readwrite 事务内比较完整旧状态并保存，不将数据库事务误作代码执行互斥。
- `test/state.test.mjs` 与 `test/state-browser.mjs`：状态机与双页面 IndexedDB 验收用例。双页面浏览器脚本已具备，但本轮尚未取得其真实浏览器执行报告。

## 实际验证

| 验证 | 结果 |
|---|---|
| 主框架 `pnpm run typecheck` | 通过 |
| P2 Node 专项（受管装载、宿主上下文、发行版本） | 122 项通过，2 项跳过 |
| P2 Chromium Web 项目专项 | 45 项通过，2 项跳过 |
| 主框架完整 Vitest（单工作线程、禁用文件并行） | 退出码 0 |
| Tauri Rust（`cargo test --manifest-path src-tauri/Cargo.toml --features debug-channel`） | 68 项通过 |
| P2 Rust 文件格式（`rustfmt --check src-tauri/build.rs src-tauri/src/routes.rs`） | 通过 |
| 商店 `npm test` | 141 项通过，0 失败 |
| Linux WebKitGTK `pnpm run test:tauri:linux` | 未完成；runner 等待 Playwright MCP 打开测试页，而该 MCP 当前无法启动；已停止等待进程 |
| 商店双页面 IndexedDB 浏览器脚本 | 用例已实现，尚无真实浏览器执行报告 |

完整回归曾在并行负载下使一项 AUTO 枚举测试超时；该测试单独重跑通过，随后完整单工作线程回归退出码为 0。不要把首次资源竞争超时记为代码回归，也不要把后续通过记成双端原生通过。全仓 `cargo fmt --check` 还会报告若干非本批 Rust 文件的既有格式差异；本批涉及的 `build.rs` 与 `routes.rs` 已单独格式化并通过 `rustfmt --check`，没有对无关文件做批量格式化。

## 安全边界与未完成项

1. `loadManaged` 需要受信协调者提供真实执行互斥并等待完整装载与失败清理；本批没有实现跨上下文执行锁或安装图事务。
2. managed codec、延迟激活和编辑器复制受管记录明确拒绝；手动导入不因此改变。
3. 真实 WebKitGTK 原生宿主契约及商店双页面 IndexedDB 浏览器验收仍待补齐。
4. 生产跨 Origin RPC、Native Registry 持久信任绑定、完整依赖图安装事务、更新/回滚和运行态停用不属于本批。
5. `BootResult.registry.issueManaged` 目前只由 `boot()` 返回，不写入全局、Cordis 或外壳；当前入口的顶层 `boot().catch(...)` 不消费该返回值。生产安装协调器尚未接入，因此没有任何 UI 或扩展可取得许可工厂。后续 P3 应由受信内置协调器持有该句柄，而不是把它公开为插件服务。
6. 主框架工作区存在其他未提交工作，本轮没有提交、推送或部署，也没有清理任何无关改动。扩展商店目录当前不是本机 Git 工作树；本轮没有初始化仓库或推送。

## 2026-12-06 补充验收

- **双页面 IndexedDB 真实浏览器 CAS 实测通过**：使用 [`scripts/run-state-browser-verify.mjs`](../scripts/run-state-browser-verify.mjs) 配合 [`scripts/state-browser-server.mjs`](../scripts/state-browser-server.mjs) 在隔离临时资料目录的真实无头 Microsoft Edge（`Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0`，`checkedAt: 2026-12-06T07:29:41.455Z`）中通过真实用户手势点击打开双顶层窗口并发执行 IndexedDB CAS。**7 / 7 项全部通过**（`status: "passed"`、`databaseDeleted: true`），覆盖并发初始化、同旧快照并发写竞争、同 revision 异文拒绝、非法 revision/回拨拒绝、await 前复制防突变、重载保留提交及损坏状态防降级。
- **主框架原生部分状态保持**：隔壁 `weftale` 仓库的 Linux WebKitGTK 原生宿主契约仍待主仓环境补齐，因此主框架 P2 整体收尾保持既有记录，不据此提前宣称跨越双端全部验收完成。
