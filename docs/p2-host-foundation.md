# P2：宿主接入基础

状态：测试中。2026-12-04 先登记本批接口后实施；实现已落地，Node 与 Chromium P2 专项通过，Tauri Rust 单元测试通过；真实 WebKitGTK 与双页面 IndexedDB 浏览器报告待补。主框架相关设计已在开发者本机文稿按原文划去、下附新文登记；本文件只保留可公开的实现约定，不复制私有文稿。

## 目标与范围

P2 连接已完成的协议验证与宿主装载边界，交付三部分：受信版本/密码学装配，明确受限的 managed ZIP 装载路径，以及独立 Registry 状态控制器和 IndexedDB CAS 适配。完整安装图、用户本次批准、生产跨源 RPC 与原生 Registry 存储接入属于 P3。

主框架本批读取基线为 97a8138930851f9933be9e852f9f325030688614；其工作区存在其他任务的文档、元数据及护栏修改，本批不得清理或夹带。

## 受信宿主上下文

构建从现有 tauri.conf.json.version 读取发行版本，当前值0.1.0，与Cargo package version核对；不改成无依据的新版本，也不将Git SHA或RPM buildId当SemVer。缺失、非法、不一致构建失败。virtual:adv-build的frameworkVersion仅由boot消费；Tauri握手核对原生与前端版本。

boot返回冻结BootResult {control,registry:{host:RegistryHostContext,issueManaged}}；shell只接收control，registry不进入全局、Cordis或可切换后端。RegistryHostContext {frameworkVersion,environment,verifyFallback}同样冻结。实际环境取唯一宿主选择结果，不能从可由扩展切换的host:backend@1自报。verifyFallback复用主框架已有的共享签名实现及固定依赖，只允许ML-DSA-65、SLH-DSA-SHA2-192s，接收P1已形成的原始签名字节，不加预哈希或context。协议层继续负责角色、指纹与仅NotSupportedError可回退的规则。

## 受管ZIP装载

新增仅受信boot/内置协调者可获得的KernelControl.loadManaged(bytes,permit)，普通load、loadBuiltin及在线翻译会话保持原语义。P2支持数据包、资源包、trusted-realm插件/Mod；managed codec、延迟激活和编辑器复制先明确拒绝。

- 原始ZIP在首个await前检查256MiB上限、拒SharedArrayBuffer并复制；使用内置ZIP reader。
- loader观测完整ZIP sha256/bytes和全部子单元dir/id/version/kind/archiveHash/signatureState/fingerprint。独立单元dir为"."，bundle沿用真实子目录；不得只相信上层自报。
- createManagedLoadAuthority()以私有WeakMap提供binding和issue(expectedFacts,lease)。预期事实复制冻结，lease原函数捕获；authorize在异步等待之前消费一次性permit。JSON、URL、窗口消息及P1验证结果不能直接变成permit。
- lease.recheck()异步读取最新受信状态，assertCurrent()同步核对真实安全代次、到期、取消与执行互斥。loader在用户裁决返回、数据挂层、代码导入派发、首次apply和成功发布前复核。
- 内置importModuleGuarded在原生stage完成后、发起import前调用同步断言，失败撤销暂存。原生通过host.module.discard({url})立即删除暂存字节/FIFO/计数；仅Shell、Release可用且沿用原握手/来源/口令。URL须为本机advmod源下64位小写十六进制标识加.js，拒异源、路径变体、查询/片段和未知字段；返回boolean，合法的已消费/已撤销URL返回false，失败路径须await清理。managed路径只接受boot固定的初始受信后端。
- 首次作用域须ACTIVE才报告成功；关闭许可后不能由软依赖迟到或重现触发apply。loader在返回或失败时关闭本次包装。
- LOADER_MANAGED_DENIED表示许可、事实或安全复核失败；LOADER_MANAGED_UNSUPPORTED表示后端/codec/延迟激活/编辑器路径暂不支持。普通错误沿用既有码。

调用方必须持有真正的执行互斥并await完整装载和清理。P2接口本身不产生用户批准，不提供跨上下文图事务；动态import派发后不能承诺可取消，也不把CAS、内存锁或有时限租约当作执行锁。

## 独立Registry状态层

createRegistryTrust({storage,anchor,crypto,now})提供snapshot、status、acceptCatalog、acceptRevocations和acceptRoots。anchor是可信配置，绝不能直接来自未验证网络响应。持久化本身属于受信边界，不能将攻击者可写的存储当作已经接受的根。

storage.load()与storage.compareExchange(expected,next)使用完整旧状态比较。状态包含format=1、registry、单调revision、时钟高水位、完整当前根及摘要/长度、目录与吊销文稿和水位、lastRecovery。整状态限16MiB，单文稿沿用P1上限，比较按固定外壳与分文稿JCS组合，避免对整状态误套8MiB或多次转义膨胀。

IndexedDB使用独立数据库adv-registry-v1、键weftale.official；同一readwrite事务读取、比较并保存。所有哈希/验签先在事务外完成，CAS冲突后重读并重新验证；禁止重提旧候选。输入在等待前复制，读出损坏、存储失败或revision溢出须拒绝，不退回空锚。时钟回拨超过5分钟拒绝，小幅回拨不能降低高水位。并发重试有界，不能无限忙等。

acceptRoots一次准备有界连续根链并最终单次提交；过期中间根可过渡，最终根必须有效。常规换根保留目录水位和全部已知吊销规则。恢复须先verifyRoot，再核对recoveryRevocations所引精确基线的摘要/长度、吊销角色签名、根版本和序号恰等于新根下限。独立verifyRecoveryBaseline允许存档基线过期，但保留结构、期限形状及未来签发检查，结果明确只用于恢复；普通acceptRevocationList不加到期绕过开关。

恢复以一次CAS提交新根、恢复标记、完整基线与水位，并清空目录；同根重放不能再次清空。持久revocations记录必含recoveryOnly:boolean：恢复写true，正常acceptRevocations成功写false；status遇true返回REVOCATIONS_RECOVERY_ONLY，尚未过期的恢复材料也不能直接证明在线就绪。正常验收可接受新鲜的同序同文，不由此强制多加序号。空存储若可信锚已带recoveryRevocations，须以RECOVERY_REQUIRED拒绝直接初始化，改用恢复前锚并通过acceptRoots提交新根和匹配基线；已有持久化恢复状态仍接受同版本根幂等，不能默默忽略恢复基线。status只有在当前根有效、目录/吊销均属于当前根且有效并满足下限时表示元数据就绪，不代表扩展可安装。

## 验证要求

主框架契约覆盖permit伪造/复用、输入替换、trust.decide与模块stage等待、真实ZIP和全部单元事实、非初始后端、迟到/重复apply、编辑器/codec限制以及普通路径兼容。新版本链和真实PQ适配须类型、网页和原生契约分别验证。

状态层覆盖并发CAS重验、历史水位保留、规则不可删、恢复错误保持旧状态、同根重放、过期中间根、存档基线、时钟回拨和跨await突变；真实浏览器双页面IndexedDB CAS单独验收，不能用内存替身冒充。

生产trust-frame/Native绑定、安装图事务和运行态停用均须后续单独登记和实测。本批不推送、发布或替换用户现有预览。


## 本轮验收记录（2026-12-04）

实施文件、验证数字与限制见 [P2 实施与验收记录](p2-implementation-report.md)。当前可确认主框架类型检查、受管装载 Node/Chromium 契约、Registry 状态 Node 测试和 Tauri Rust 单元测试通过。Linux WebKitGTK runner 需要 Playwright MCP 打开测试页；当前该动态 MCP 缺少启动模块，故原生浏览器契约未执行完成。双页面 IndexedDB 页面与服务器已实现，但本轮没有取得浏览器报告。状态保持“测试中”，不提前结案。
