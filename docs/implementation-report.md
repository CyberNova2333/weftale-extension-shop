# 扩展商店 P1 实施与验收记录

日期：2026-12-04（北京时间）。

## 结论

P1「协议校验基础」已完成。项目从设计与类型声明推进到可运行的协议核心、CLI 和测试：18 类公共对象有运行时结构检查，签名及元数据验收使用真实密码学验证，最终 Node 测试 104 项通过、0 失败、0 跳过，TypeScript 调用契约通过，真实浏览器验证完成。

本结论的范围是协议校验基础。商店页面、发布控制面、ZIP 获取与解包核验、持久化信任状态、依赖图安装和宿主激活事务属于后续阶段。本批代码已写入本机 weftale-extension-shop 项目；GitHub 仓库复核时仍为空，本轮没有提交、推送或部署。

## 实施依据与范围

前一阶段已复核架构及恢复原 Codex 会话。本批按 docs/implementation-plan.md 先登记，再实施，保留前端无关、静态分发、宿主独立准入的方向。

主框架行为依据固定提交 2b41caa67221bd83e1cc42aaa1f9753e49e573a1 的 manifest、inspect、loader、guard 和 signature 接口。特别复核了四档单元、codec 隔离路径、写边分类、逐文件归档摘要与现有 load/unload 能力。本批所有项目写入均位于扩展商店目录，没有修改主框架或私有设计原文。

## 交付代码

| 模块 | 已实现内容 | 明确边界 |
| --- | --- | --- |
| src/protocol/json.mjs | 严格 UTF-8 JSON、重复键拒绝、JCS、Base64url、深度/节点/字节预算 | 不执行 getter/toJSON；只接受 JSON 数据，共享可变字节视图须先由调用方生成私有副本 |
| src/protocol/semver.mjs | 完整 SemVer、预发行排序、精确版本与闭开区间 | 禁止 +build；最多 256 字符，数字组件按字符串比较 |
| src/protocol/validate.mjs | 18 类对象、未知字段、枚举、角色、单元、来源、依赖、目录、回执图检查 | 结构合法不等于命名空间、签名、归档或安装授权有效 |
| src/protocol/verify.mjs | SHA-256、指纹、域分离、提案与双签、根阈值、连续换根、历史发行许可、元数据时间和水位 | 无网络/存储副作用；可信锚、先前状态及兼容后端由可信调用方提供 |
| src/protocol/index.mjs / index.d.mts | 浏览器及 Node 共用入口与调用类型 | 深冻结快照类型保留 NonEmpty/签名元组，可组合传递已接受根 |
| scripts/registry-check.mjs | 有预算的普通文件读取、结构检查、可选原生验签与结构化错误 | 默认 signatureStatus=not-checked；需要根授权时显式验证独立根指纹 |
| scripts/browser-smoke-server.mjs | loopback 白名单服务器与动态公开签名向量 | 测试私钥仅在内存生成，不返回、不写盘；仅用于协议浏览器验证 |

核心为原生 ESM，没有新增第三方运行依赖，也不导入 Node、Tauri 或 UI 框架。Node API 仅存在于 CLI、测试和临时测试服务器。

### 结构覆盖

覆盖 manifest、proposal、submission、root、catalog-head、revocation-list、catalog-index、catalog-directory、catalog-page、catalog-detail、retired-approvals、version-binding、unit-binding、install-intent、install-challenge、install-request、install-result、install-receipt。

明确要求 manifest 时，单签 proposal 不能借助类型推断降级通过。正文与签名槽、来源声明、ZIP 摘要位置、单包内部身份均须对应。回执图校验包唯一性、引用闭合、从根可达、无环、最多 128 包与 16 层。

依赖重复按实际环境判定：同 ID 在完全不相交的 browser/desktop 环境可以分别锁版本；同环境重复 ID 拒绝。结构检查还不能替代读取全部依赖清单后的闭包解析。

### 密码学与状态语义

默认通过 WebCrypto 验签。只有原生 importKey/verify 抛出 NotSupportedError 时，才调用可信宿主显式提供的兼容函数；原生 false、DataError、OperationError 或兼容函数返回非严格 true 都拒绝。生产核心不包含自动下载或默认兼容实现。

签名消息为角色前缀、NUL 与 JCS 正文的完整拼接，不预哈希。固定校准向量长度 209 字节，SHA-256 为：

`sha256:13ccbc963b8eb68cc5f2ab9687dcc154ddf71f50fcf3bab69f68a6cd158b63a3`

根锚须由调用方事先信任。普通连续换根同时满足旧根和新根的阈值，并且不降低序号下限。新根文件保留旧根见证签名；以后按同版本钉住原文复核时，只按当前根角色计票，不因历史签名已退出当前角色而拒绝。

具有恢复引用的连续换根只返回 recoveryRequired=true 的候选。恢复基线验证、根/水位/吊销规则的原子替换尚未实现；不能直接用该候选替换已接受状态。同版本已经接受的恢复根不会重复触发恢复。

在线元数据检查根版本、有效期、序号下限、回滚及同序异文；普通吊销更新只能追加，不能删除或改写此前接受的规则。签发时间允许最多领先可信时钟 5 分钟，到期没有宽限。所有异步验证的文档、签名、根、历史批准表和先前状态在首次 await 前复制并冻结；返回候选不替代最终事务对时间、水位及安全代次的再次检查。

## 实际验收

### Node 与类型

环境：Node 26.14.0；现有 TypeScript 7.0.2。测试没有安装第三方包。

| 检查 | 数量 / 结果 | 证据文件 |
| --- | --- | --- |
| 结构及对象语义 | 38 项通过 | test/validation.test.mjs |
| 独立攻击测试 | 32 项通过 | test/adversarial.test.mjs |
| 真实密码学与状态回归 | 25 项通过 | test/verification.test.mjs |
| CLI 进程级测试 | 9 项通过 | test/cli.test.mjs |
| 最终合并执行 | **104 通过，0 失败，0 跳过**；约 3.32 秒 | node --test test/*.test.mjs |
| 数据与 API 编译期契约 | 通过，无诊断 | spec/contract-cases.ts、spec/api-cases.mts |

密码学专项使用只驻内存的一次性真实密钥。ML-DSA-65 双签通过实际 WebCrypto；SLH-DSA-SHA2-192s 阈值与换根通过明确注入的测试专用 Node 密码库后端。异常回退用例中的替身只用于确认控制分支，不被当作密码学正确性的证据。

### 真实浏览器

时间：2026-12-04 19:57:38（北京时间）。环境：独立 headless Microsoft Edge 158.0.4370.45，Chromium 158.0.8127.89，Linux。

直接加载生产入口 src/protocol/index.mjs。8 项基础检查全部通过：原生 ESM/安全上下文、严格 JSON/JCS、Base64url、SemVer、发行清单/根结构、原生 SHA-256、内容引用及 209 字节签名域校准。

| 算法 | 真实浏览器结果 |
| --- | --- |
| ML-DSA-65 | 原生真实有效签名通过；改正文、改签名字节均返回 SIGNATURE_INVALID |
| SLH-DSA-SHA2-192s | importKey 报 NotSupportedError / Algorithm: Unrecognized name；核心返回 CRYPTO_UNAVAILABLE；没有记为成功验签 |

页面异常、控制台错误、网络错误均为空。本任务创建的浏览器和 loopback 服务器已关闭，没有操作用户已有浏览器。浏览器支持情况只描述该实测版本，不推断所有浏览器。

## 审查中解决的问题

1. 来源 URL 的控制字符可能被 URL 解析器静默删除。现于解析前拒绝原始空白、C0/DEL 和反斜线；这修复输入歧义，不把它描述成已经发生代码执行。
2. bundle 目录仅比较普通排序的邻项可能漏掉被相似目录隔开的父子重叠。现按路径层级排序检查，保留合法的相似但独立目录，并避免逐级拼接的平方开销。
3. 单元声明必须符合真实宿主投影。数据档、plugin/mod 写边分类及 codec 执行等级均补上双向约束；合法 invokes 保持可用。
4. 换根后同一完整根文件再次成为已钉住锚时，历史见证签名不能使其被误拒。已补轮换后复核回归。
5. 原始 JSON 字节也明确拒绝 SharedArrayBuffer 视图，使公开字节输入与异步验证的快照约定一致。
6. 类型层的深只读映射保留 NonEmpty 和固定签名元组，已验证根可以在类型层继续用于后续验签；负例仍拒绝缺失可信根和改写验证快照。

第二轮独立审查未发现新增的错误授信、回退放行、恢复状态隐瞒或跨 await 文档替换阻断项。该结论是本次范围内的代码审查和回归结果，不代表完整系统安全审计。

## 重跑

在项目根目录：

```sh
npm test
npm run check -- --help
node scripts/browser-smoke-server.mjs
```

浏览器命令打印本机 URL；打开查看结构化结果，完成后 Ctrl+C 关闭服务器。入口区分 verified、unsupported 和 failed。

类型检查：

```sh
tsc --ignoreConfig --strict --noEmit --target es2022 --lib es2023,dom \
  --module nodenext --moduleResolution nodenext \
  spec/contract-cases.ts spec/api-cases.mts
```

CLI 默认只做规范字节和结构检查。提案可以 --verify；发行清单/根/在线元数据还需 --trusted-root 与独立取得的 --trusted-root-sha256。--previous 必须是此前已接受的同类原文，不能用本次未验证响应代替它。

## 下一阶段接点

P2 的入口是可信宿主发行版本、执行前安全复核与独立信任存储。须按主框架规则先登记具体接口，再改宿主。SLH 浏览器兼容后端应从可信宿主已有、审核过的本地能力接入，不由待安装包提供。

P3 再完成依赖图获取、完整包/单元冲突检测、用户本次批准、跨上下文互斥、安装回执及失败恢复。P4 接受保护的 PR/审核/签名/不可变发布与静态目录提升。商店 UI、域名和生产部署在相应阶段确定。

来源 URL 的静态拒绝规则仍需配合获取阶段的 DNS、地址固定与逐跳重定向校验；本批没有实现或宣称完成该获取流水线。
