# 扩展商店实施登记

## P1：协议校验基础

状态：已完成，2026-12-04。104 项 Node 测试、TypeScript 契约与真实浏览器验证已完成；详见[实施与验收记录](implementation-report.md)。依据已复核的 Registry v1 协议推进第一批独立实现；该批不选择商店 UI，不配置生产端点、密钥或发布权限，不改动主框架宿主。

目标是使浏览器宿主、PR 检查器和后续发布服务共享同一组可测试的数据校验与签名字节规则。

| 模块 | 本批实现 | 边界 |
| --- | --- | --- |
| 严格 JSON 与 JCS | UTF-8、重复键、孤立代理字符、深度/节点/字节预算、规范序列化与内容摘要 | 外部元数据使用规范字节；不将 JSON.parse 或类型断言当作校验 |
| 协议结构及语义 | 对 v1 声明的公共对象检查必需/未知字段、枚举、摘要、时间、版本区间、单元组合、根角色和引用约束 | 命名空间所有权、源码可达性和ZIP内容仍需获取/审核阶段取证 |
| 密码学验证 | 域分离签名字节、公钥指纹、角色/长度、双签及根阈值；默认使用原生 WebCrypto | 兼容验签器由可信调用方显式注入，不从包或网络下载；算法不支持才可使用兼容后端 |
| 元数据验收 | 有效期、根版本、序号下限、低序号与同序异文、吊销规则不可悄悄删除 | 纯验证及候选结果，不冒充数据库原子提交或完整恢复安装器 |
| 使用入口 | 原生 ESM 模块、Node CLI、离线测试和浏览器模块验证 | 核心模块不导入 Node、Tauri 或 UI 框架；CLI单独使用Node文件API |

实现采用原生 ECMAScript modules，公开数据类型继续由 spec/registry-v1.d.ts 描述；测试使用 Node 内置 test/assert，无新增第三方运行依赖。此选择不限定未来商店前端技术栈。单次 JSON 默认上限为8 MiB，头/根/索引/卡片页按协议采用更小预算；默认最大嵌套深度64、节点数200000，均先计量后处理。

不得把原生算法暂不可用写成验证成功。注入兼容验签器属于可信宿主配置，测试替身不得成为生产默认。标准库/协议原语测试与真实安装、浏览器原生后量子算法支持、生产流水线验收分别记录。

## P1 实施细则

公共结构入口覆盖 18 类对象。对外数据声明继续使用 spec/registry-v1.d.ts，模块调用类型由 src/protocol/index.d.mts 给出；纯数据类型检查与实际 JSON、密码学验证各自保留证据。

- SemVer 文本最多 256 字符，范围最多 518 字符；数字组件不转成 JavaScript Number。此为 v1 本实现的资源界限。
- 依赖唯一性按实际环境判断：同 ID 的 browser/desktop 边完全不相交时，可以分别锁不同版本；同一环境内不允许重复 ID。每个环境的直接依赖至多 127 个，为包含根包的 128 包闭包上限留位。实际回执图仍要求单一环境、唯一包 ID、无环、全部可达、最多 16 层。
- bundle 单元目录互不重复、互不包含；检查所有目录层级，避免排序中间项隐藏父子重叠。
- 数据单元禁止 caps、registers、hooks、intercepts、isolateProvides；代码单元依三类写边划分 plugin/mod。translate:codec@1 登记与 isolated-codec 双向对应；invokes 不参与四档分类并保留合法声明。这些约束来自既有宿主，动态 RPM/能力判定仍由宿主完成。
- 来源 URL 原文先拒绝空白、C0/DEL 和反斜线，再检查 HTTPS、凭据和明显本机/私网字面地址。域名解析、地址固定、每次重定向及获取隔离属于后续发布获取阶段，不能由本结构器证明。
- 公共元数据字节必须规范。直接对象输入先限制为普通 JSON 数据；异步验签在第一处 await 前复制、结构校验并深冻结。共享可变字节视图被拒绝；调用方可在自己的同步协议下先生成普通私有副本。
- 时间规则沿用协议：签发时间最多领先可信时钟 5 分钟；到期没有宽限。验证函数固定调用时 now，最终激活/持久化事务须再次核对当前有效期和安全代次。
- 根信任来自预置锚或此前已接受的根。连续换根仍携带旧签名；同版本已钉住的完整文件复核只按当前根角色计阈值，保留历史见证签名。普通换根不得降低下限；带恢复引用的连续新根仅返回 recoveryRequired 候选，完整恢复仍待宿主事务。
- Node CLI 默认报告结构检查，验签需显式 --verify。需要根角色授权时还需 --trusted-root 与独立取得的 --trusted-root-sha256；CLI 不提供默认兼容后端，不获取网络资源、不写入信任状态。

## 后续阶段

<del>P2 为可信宿主版本、执行前安全复核和独立信任存储接口，须先按主框架设计文稿流程登记具体接口再改宿主。P3 为依赖图与安装事务。P4 为 PR/发布控制面及静态对象发布。UI、域名、生产密钥和部署选择在进入对应阶段前确定。</del>

**P2 当前状态（2026-12-04）：测试中。** 已先登记并实现可信宿主发行版本／PQ 兼容绑定、受管 ZIP 装载与执行前复核、独立 Registry 状态控制器和 IndexedDB 完整状态 CAS。Node、Chromium 专项、主框架完整单工作线程回归、Tauri Rust 单元测试均通过；Linux WebKitGTK 原生契约等待 Playwright MCP，当前 MCP 缺少启动模块，尚未执行完成；双页面 IndexedDB 浏览器脚本尚未取得真实浏览器报告。详见 [P2 宿主接入基础](p2-host-foundation.md) 与 [P2 实施记录](p2-implementation-report.md)。

**P2 商店侧浏览器补充验收（2026-12-06）：** 已在隔离资料目录的真实无头 Microsoft Edge 完成双页面 IndexedDB CAS 验证（7/7 通过）；主框架 Linux WebKitGTK 原生契约仍待主仓环境补齐，详见 [P2 实施记录](p2-implementation-report.md#2026-12-06-补充验收)。

**架构定型记录（2026-12-06）：** 已确认生产部署与前端技术栈为 **GitHub Pages（`https://shop.weftale.cbnv.me`，托管 Astro 7 中英双语静态前端与 `/v1/` 静态元数据 JSON）+ 单插件独立 GitHub Release（`ext-<id>-release/<sha256hex>.zip`，不开启仓库级 Immutable Releases）**；在线角色密钥（`release` / `catalog` / `revocation`）起步托管于三个独立 GitHub Protected Environments 并定时合并续签，离线根保持 2-of-3 `SLH-DSA-SHA2-192s`；历史绑定与水位归档至月度受保护 Release `ledger-YYYY-MM`。详见 [GitHub Pages 架构设计](github-pages-architecture.md)。

**阶段 1 当前状态（2026-12-06）：本机实现与离线/模拟验收已通过（未初始化 Git / 未推送 / 未实网部署）。** 已落地 `src/cli/`（原生 Node 26 PQ 加密、有界 ZIP、Weftale 包取证与统一 `weftale-shop` CLI）、`policy/` 与 `.github/CODEOWNERS` 治理骨架、`tools/pipeline/`（PR 校验、Release 幂等上传、目录与月度账本构建、只增保留门禁及实网探活）和 4 份工作流（`.github/workflows/`）；`npm test` 151 项通过，详见 [阶段 0/1 实施记录](phase1-implementation-report.md)。

**阶段 2 当前状态（2026-12-06）：静态前端、控制面合流、本机单测及 Edge / Firefox 实测已完成（WebKit 与线上 GitHub 部署待补）。** 已在独立子包 `site/` 实现 `astro@7.4.14` 中英双语静态站（21 页零内联 CSP 合规）、客户端实时验签与动态吊销拦截、Web Worker 分片检索及纯本地提案校验器，详见 [阶段 2 实施记录](phase2-implementation-report.md)。

**阶段 3 与四端及发布基线验证全部完成（2026-12-06 — 2026-12-07）：商店端、WebKitGTK + Firefox + Edge/Chromium 三引擎实测、`weftale` 宿主 P3 四端原生端验收及干净树 `build:release` 均已通过。** 已实现 P3 纯核心（[`src/installer/`](../src/installer/index.mjs)）、[`docs/p3-host-integration-spec.md`](p3-host-integration-spec.md)、[`docs/launch-runbook.md`](launch-runbook.md)、[`examples/starter-datapack/`](../examples/starter-datapack/README.md)、全流程发布干跑（[`scripts/run-release-dry-run.mjs`](../scripts/run-release-dry-run.mjs)）及 [`scripts/run-site-webkit-verify.mjs`](../scripts/run-site-webkit-verify.mjs)，补全 [`src/protocol/verify.mjs`](../src/protocol/verify.mjs) 的 WebKit `raw-public` 二次探测兼容回退，并同步 [`src/installer/intent.mjs`](../src/installer/intent.mjs) 的 Chromium `< 130` `weftale://` 透明非特殊协议兼容与端口拒收；商店全量 `npm test` 165 项通过。`weftale` 主仓亦已完成 P3 四端跨平台验收（Linux WebKitGTK、Android 14 System WebView、Windows 11 NTFS Rust + WebView2、macOS 15.8.3 原生 Rust 单测/构建/Tauri IPC 冒烟 + `WKWebView`）以及提交后干净工作树 `build:release`（`buildId: 2026.12.07-d68e4736`）、非 `debug-channel` 原生编译与 `scan:release` 扫描，详见 [阶段 3 就绪与三引擎验证报告](phase3-shop-readiness-report.md)。

**后续顺序：**
- **仓库上线与公网联调**：人类管理员完成离线 2-of-3 根仪式、`weftale` / `weftale-extension-shop` 远端推仓、GitHub Protected Environments 与 Pages 首次发布探活；
- **阶段 4（按需加固）**：视生态规模迁出在线签名服务（OIDC + TLS `X25519MLKEM768`）或挂载只读边缘/对象存储浏览器直装加速层。
