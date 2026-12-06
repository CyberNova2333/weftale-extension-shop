# weftale 扩展商店架构与静态分发协议 v1

**评审稿 · 2026-12-06 修订（对齐 GitHub Pages + 单插件独立 Release 架构）。** 推荐让 Registry 审核并镜像开发者签过的 ZIP。商店给同一份发行清单加签，再发布一个可原子替换的目录入口。2026-12-06 起，生产托管与分发已定型为 **GitHub Pages（`https://shop.weftale.cbnv.me`，前端与 `/v1/` 静态元数据）+ 单插件独立 GitHub Release（`ext-<id>-release` 归档各版本 ZIP）**，详见[GitHub Pages 架构设计](github-pages-architecture.md)。商店页面只读静态 JSON。用户批准本次精确安装后，由宿主重新解析版本、核验授权并装载本地字节。目录读取服务无需账户、查询后端或服务器会话；审核、签名与发布控制面仍须保留事务和审计状态。本稿规定架构与协议。P1 的严格数据校验与密码学验证基础已实现，状态见[实施登记](implementation-plan.md)；商店页面、发布控制面与完整安装事务仍待后续阶段。

以 `paper.studio-skin@1.4.2` 为例，网页可以从一张卡片发起安装。宿主从自己的可信目录找到该版本的双签清单，用清单中的 SHA-256 取得并校验 ZIP，再让 weftale 核验包内的 `pack.json`。上游即使替换同名附件，已经上架的这个版本仍指向第一次审核的字节。发现恶意内容时，独立的吊销列表可以直接阻断它，无需等待搜索索引重建。

**宿主接点。** 已按 weftale `2b41caa67221` 核对四档单元、组合包、单文件 ESM、逐文件哈希与清单验签及 `KernelControl.load/unload`。下文的商店清单、跨域安装入口、依赖事务和对已安装包的吊销处置均为拟议契约。完整字段以配套 TypeScript 声明为准，本文规定其线上编码与跨字段约束。[协议类型](../spec/registry-v1.d.ts) · [宿主包清单](https://github.com/CyberNova2333/weftale/blob/2b41caa67221bd83e1cc42aaa1f9753e49e573a1/src/core/kernel/manifest.ts) · [宿主核验](https://github.com/CyberNova2333/weftale/blob/2b41caa67221bd83e1cc42aaa1f9753e49e573a1/src/core/kernel/inspect.ts) · [控制面入口](https://github.com/CyberNova2333/weftale/blob/2b41caa67221bd83e1cc42aaa1f9753e49e573a1/src/core/kernel/index.ts)

## 宿主接入范围与当前边界

证据状态：下表的“已有能力”按上述固定源码提交核对；“仍需新增”是实施门槛。本稿未修改宿主，也未改变其既有设计登记规则。主框架以 Cordis 管理插件，在浏览器与 Tauri 宿主间复用核心；商店负责分发四档扩展，不增加根插件或修改构建期 RPM。

| 接点 | 已有能力 | 仍需新增或验证 |
| --- | --- | --- |
| 包格式与装载 | 四档单元及 bundle、单文件 ESM、随机读 ZIP、逐文件哈希与包内验签，`load(ref): Promise<LoadOutcome[]>` / `unload(id)` | 商店外层双签、静态索引与镜像 ZIP 的分发验证 |
| 主框架分层 | `core/shared` 不依赖 Node/Tauri；宿主能力在 `host`，根插件经 Cordis 契约交互 | 商店安装控制面须沿宿主受信边界接入，不得由普通插件取得控制面引用 |
| 统一版本 | Tauri 配置有版本；前端 `package.json` 没有同口径发行版本字段 | 两端一致、由受信构建给出的宿主 SemVer；缺失则拒绝 `hostRange` 安装，不用 Git SHA、RPM 哈希或契约版本代替 |
| 信任与吊销 | 现有官方签名名单、独立信任源、个人授权与 guard | 商店独立的根链、目录/吊销水位、规则全集、恢复事务及运行态隔离 |
| 激活与持久化 | 单包/单元装载和卸载、各自宿主存储能力 | 依赖图事务、回执、跨上下文执行互斥、完整闭包失败恢复 |
| 授权后的执行边界 | `loader` 等待 `trust.decide()` 后会重做宿主准入，再进入模块导入与挂载 | 在第一条代码/挂载副作用之前复核商店吊销、安装批准和执行代次的受信钩子；外部只包住 `load()` 前后不能提供该保证 |
| 入口与反馈 | 现有外壳及受信界面 | HTTPS/深链意图解析、本次安装确认、窗口消息、公开失败原因 |

商店的 `Root/RevocationList` 与框架已有 `SigningListBody/TrustBinding.updateSigningList` 是不同协议和信任域，须分开存储、验证和授权。即使它们在同一个受信 Origin 中实现，也不能互相写入根、公钥或个人授权；商店通过审核不自动获得框架“官方发布者”身份。

涉及宿主新增接口、控制面或架构的实现，须先按本机私有设计文稿的规则登记并获得相应设计授权，再改宿主代码。私有文稿保持本地，不把原文或摘录放入本仓。商店独立设计可供评审，不能当成宿主已实现这些接口的证据。

## 1. Registry 仓库与数据契约

### 写入边界

以下是目标布局。`dist/` 表示 Actions 工作区生成并整站原子部署到 GitHub Pages（`https://shop.weftale.cbnv.me`）的文件树；源分支 `main` 只保存提单、政策与前端源码；各扩展的二进制 ZIP 归档至对应插件的独立 GitHub Release（`ext-<id>-release/<sha256hex>.zip`），发布历史绑定与水位账本同步归档至按月分桶的 `ledger-YYYY-MM` Release。

```text
submissions/<namespace>/<request-id>.json    开发者提交 publish 或 yank，合并后追加保留
policy/owners/                              命名空间、GitHub 数字主体 ID、公钥及转移记录
policy/{admission,recipes,taxonomy}/         审核门槛、固定构建配方、分类词表
security/revocations/                       安全维护者审核的追加式吊销请求
trust/roots/                                离线签好的根版本、角色、公钥与接替记录
spec/                                       版本化类型、P1 校验器与编译器正反例
site/                                       Astro 5 中英双语静态商店源码
.github/{CODEOWNERS,workflows/}              受保护的审核归属和流水线
dist/v1/                                    [部署至 GitHub Pages]
  head.json                                 当前签名目录头
  revocations.json                          当前签名吊销全集
  roots/<n>.json                            各代签名根
  objects/sha256/<hex>.json                 清单、索引、分片及其他不可变 JSON
  bindings/<id>/<version>.json              首次发布的永久绑定
  units/<id>/<version>.json                 独立或内嵌单元的内容绑定
  history/<role>/<rootVersion>/<seq>.json   catalog、revocation 的签名元数据原文
# Release 归档（不占用 Pages 1 GiB 容量）：
#   ext-<id>-release/<sha256hex>.zip        单插件全部历史版本已审核 ZIP
#   ledger-YYYY-MM/...                      月度不可变发布回执、水位快照与全量账本清单
```

开发者 PR 只能追加自己有权操作的提单。上架和更新使用 `publish`。普通撤架使用 `YankRequest`，由当前命名空间登记的发布者签署具体版本集合及原因。所有权变更、配方、根、工作流和紧急吊销走各自的受保护路径与审核人。`dist/` 仅由发布工作流写入。静态源仅开放读，构建区、签名服务、发布写入身份位于控制面。

### 线格式与发行身份

| 对象 | 必需信息 | 消费者可以据此判定 |
| --- | --- | --- |
| `Manifest` | `id/version/kind`、展示字段、`publisher.key`、`hostRange`、`environments`、`units[].permissions`、`dependencies`、`artifact.{url,bytes,sha256,mediaType}`、`source`、两份 `signatures` | 确切的发布者、安装字节、签署的来源声明、权限、依赖和执行环境 |
| `SignedCatalogHead → CatalogIndex` | 已签的 `sequence/rootVersion/expiresAt/minRevocationSequence/index`。索引含 `featured/listedCount/directory` | 验证同一快照，首屏只取卡片，按 ID 区间找列表页和详情 |
| `CatalogDetail` | 每个历史版本的 `state/hostRange/environments/manifest` | 解析相容版本，显示撤架原因，定位唯一的双签清单 |
| `SignedRevocationList` | 独立角色签名、序号、有效期、完整 `entries`。每条有 `ruleId/selector/reason/notice/issuedAt` | 按包或单元 ID、版本区间、ZIP 摘要、单元摘要、发布者或商店发行密钥阻断 |
| `Root / VersionBinding` | 各角色允许的公钥与阈值、序号下限、退役发行密钥的历史摘要集合。另按 `id/version` 记录提案摘要和最终清单引用 | 引导信任、换钥，发布失败后复用首次成功写入的字节 |

1. **命名。** 商店 ID 使用小写 ASCII，长 3–128，形如 `paper.studio-skin`。点分段，每段满足 `[a-z0-9]+(?:-[a-z0-9]+)*`，至少两段，按完整段独占命名空间。拒绝重叠授权、保留前缀、宿主 RPM（根插件清单）及内置 ID。首登同时核验 GitHub 数字主体、命名空间控制证明和发布公钥挑战签名。名称相似、大小写或 Unicode 混淆进入人工复核。转移需原、新持有人双签并由维护者复核。丢钥走独立的双人恢复审核。撤架后保留占位。
2. **版本。** `version` 使用 SemVer 2.0。v1 发行坐标禁用 `+build`，避免两个优先级相等的坐标。P1 实现将版本文本限制为 256 字符、区间文本限制为 518 字符，数字组件按十进制字符串比较，避免 Number 精度合并。`VersionRange` 只接受完整精确版本或 `>=L <U`，中间一个 ASCII 空格、边界有效且 `L < U`，用 SemVer 优先级比较。常规自动选择跳过预发行版，显式选择才安装。吊销区间按同一顺序包含落入区间的预发行版。`hostRange` 比较宿主发行版本，`targets`、`ir` 继续使用宿主自己的契约检查。Web 和桌面须从受信构建信息报出同口径的宿主 SemVer，未知时停止安装。[SemVer 2.0](https://semver.org/)
3. **编码。** 所有公共 JSON 文件使用 UTF-8、无 BOM、无尾换行，按 RFC 8785 JCS 序列化。安全字段严格解析，拒绝重复键、未知字段或枚举、非法 Unicode、不安全整数。`bytes` 为正安全整数，序号和根版本从 1 递增，序号下限可为 0。时间为 UTC 整秒。数组按协议顺序输出，集合去重。摘要为 `sha256:` 加 64 位小写十六进制。`JsonRef` 的 URL 固定由摘要推导，先验长度和摘要再解释对象及其 `schema/registry/type`。未知主版本从新路径协商。传输编码解码后的字节用于对象寻址。[RFC 8785](https://www.rfc-editor.org/rfc/rfc8785)
4. **不可变单位。** 每个 `(id,version)` 对应一个 ZIP 和一份双签清单。`artifact.url` 在协议正文中固定保持为逻辑内容路径 `/v1/blobs/sha256/<自身摘要的 hex>.zip`，无 query、fragment 或跨域重定向，以保持 P1 校验契约稳定（[`validate.mjs`](../src/protocol/validate.mjs)）。在当前 GitHub Pages + 单插件独立 Release 架构下，实际 ZIP 按扩展 ID 归档于 `https://github.com/<owner>/<repo>/releases/download/ext-<id>-release/<sha256hex>.zip`（文件名仅使用 64 位小写十六进制加 `.zip`，规避长 ID/版本名超过 255 字节与符号清洗问题，并由双签 `artifact.sha256` 与 `bytes` 保证不可变）；未来若在 `shop.weftale.cbnv.me` 前挂载只读边缘镜像或对象存储直出 `/v1/blobs/sha256/<hex>.zip`，历史双签清单无需任何重签或协议修改即可切换。双端通用包在两端取同一份字节。需要不同字节的变体使用独立 ID。发行内容、描述、依赖或权限变更均发新版本。撤架和分类展示状态由新目录快照表达。
5. **两种摘要。** `artifact.sha256` 对完整 ZIP 字节计算，重压缩也会改变。`units[].archiveHash` 按宿主规则，对“相对路径 → 带标签的文件 SHA-256”表做 JCS 再哈希，包括 `pack.json` 和存在的 `signature.json`。包内 `files` 则覆盖除这两个文件外的全部内容。PR、发布和装载都要对上各自的摘要。外层商店清单放在 ZIP 之外，签名无自引用。
6. **分层与权限。** `datapack/resourcepack/plugin/mod` 对应宿主四档。单元包 `units` 恰有一项，`dir="."`，ID、版本、档位与外层一致。`bundle` 的各子目录与原生 `units` 一一对应，逐项核验，禁止嵌套、重复 ID 或跨发布者夹带。v1 同一命名空间内的代码单元须由外层发布者密钥签署。纯数据单元可无包内签名，存在签名时也须有效且归属一致。各单元按包列出 caps、可选性、注册位、写边、持久化及运行方式，和实际解析结果比对。宿主缺省的集合投影为 `[]`，未声明持久化为 `null`，代码单元必须有明确持久化值。
7. **环境与依赖。** `environments` 是 `["browser"]`、`["desktop"]` 或二者，求交后仍须通过能力与根契约检查。依赖同时声明适用环境、版本范围、已审核的精确版本及清单摘要，以同一目录快照校验整个闭包。每个必需依赖均须 listed、匹配范围且通过准入。可选依赖缺失或单独不兼容时明确显示降级。默认跳过不可用的可选项，不可执行已吊销项。按依赖先行顺序装载，同一实际环境闭包中的同 ID 多版本、环、隐式远程代码和不同来源抢占同一活动单元一律报冲突。同 ID 的依赖边只有在适用环境完全不相交时才可分别锁不同版本；同一环境不能重复声明该 ID。相同精确依赖可共享，锁定结果写入安装回执。

8. **来源声明。** `source` 位于 `ManifestBody`，随开发者提案和商店发行共同签署，不另放在提单外层。源码仓库、完整 commit、预构建 URL 或固定配方改变，均改变已签正文；同一已签提案不能另配来源。`repository` 与预构建 URL 只允许无凭据的 HTTPS 公共地址；完整 commit 须符合对应仓库的 Git 对象格式并经 CI 实际解析。来源签名证明发布者作了该声明，不自动证明可重现构建。宿主只将其作为展示和审计数据，下载、执行仍只使用已签的镜像 ZIP。
9. **单元执行等级。** `isolated-codec` 只适用于 `plugin`，只能登记 `translate:codec@1`，每项提供非空且去重的 `formats`，不得声明其它登记位以及 hooks、intercepts、isolateProvides 写边。`writes.invokes` 仍按宿主独立的服务/方法策略判定，不为隔离 Worker 新增任意服务调用通道。`mod` 只能是 `trusted-realm`；数据两档只能是 `data`。宿主根据实际清单复算，不能相信包自行选择的较低等级。
10. **包与单元的身份。** 依赖解析采用包的 `(id,version,manifest)`；执行前另外遍历完整闭包，以单元坐标、摘要和来源检查冲突。相同精确包依赖只激活一次。`UnitBinding` 可引用相同内容，不代表两个不同 ZIP 内的同名单元可以重复执行或自动合并。若宿主没有经过验证的单元共享能力，跨包的活动单元重叠在任何 `load` 前报 `DEPENDENCY_CONFLICT`。不因这项检查改变既有 bundle 的 ID 规则。

解析器在读取正文时计量 HTTP 内容解码后的字节。建议 v1 上限为目录头 32 KiB、每代根 256 KiB、其它单个 JSON 8 MiB，首页及分页另取第 5 节的更小上限。P1 解析器同时限制嵌套深度 64、节点数 200000（包含属性名与值）；调用方只能收紧这些 JSON 上限。依赖闭包默认最多 128 个包、深度 16。写端以同一预算验收后才提升快照，超限的安全列表须在达到上限前升级协议，禁止截断。运行时 Schema 与类型声明须用同一组正反例验证，ID 归属、引用一致性和签名属于额外的语义检查。

TypeScript 声明只约束编译期结构，`Digest`、`SemVer` 等别名不能验证实际 JSON，类型断言也不是验签。P1 的[运行时入口](../src/protocol/index.mjs)提供严格 JSON、预算、结构及本对象内语义检查，并单独提供验签原语。命名空间、跨对象引用、完整归档与安装事务仍由后续层验证；不得把 `JSON.parse()` 的结果或结构校验通过直接当作可信安装对象。配套[类型正反例](../spec/contract-cases.ts)只验证类型能表达和拒绝的组合。

### 签名、密钥与新鲜度

所有外层签名字节均为 `UTF8("weftale.registry/v1/" + role) || 0x00 || UTF8(JCS(signed))`。用 FIPS 204/205 的纯签名模式和空算法上下文，签完整消息。签名的 `role` 必须与对象类型及所在签名槽一致。公钥和签名用无填充 Base64url。`keyId` 为原始公钥字节的带标签 SHA-256。两算法的公钥/签名字节数分别为 1952/3309 和 48/16224。验证器校验规范编码、算法、长度、角色、公钥指纹及签名。`Manifest.signatures` 固定按 publisher、release 顺序。原生包内 `signature.json` 沿用宿主的 Base64 与对 `JCS(pack.json)` 原文的签名规则。[FIPS 204](https://csrc.nist.gov/pubs/fips/204/final) · [FIPS 205](https://csrc.nist.gov/pubs/fips/205/final) · [宿主签名配置](https://github.com/CyberNova2333/weftale/blob/2b41caa67221bd83e1cc42aaa1f9753e49e573a1/src/shared/signature-profile.ts)

| 角色 | 推荐配置 | 授权边界 |
| --- | --- | --- |
| `publisher` | 开发者用 `ml-dsa-65` 签完整提案。代码单元另签包内清单 | 商店对照受保护的命名空间登记验签。密钥随正文被商店加签，宿主重新核对开发者签名与指纹 |
| `release` | 独立 ML-DSA-65 发行密钥，阈值 1 | 对审核通过的同一正文加签，证明商店认可该 ID、发布者、版本及 ZIP。私钥留在隔离签名服务 |
| `catalog / revocation` | 各自独立的 ML-DSA-65 密钥，阈值各 1 | 分别签目录头和紧急列表，二者可独立发布、续期 |
| `root` | 宿主预置已验证的根及静态源。配置三把离线 SLH-DSA-SHA2-192s 公钥，阈值 2 | 分配角色、换钥和灾难恢复。根私钥不进入 Actions。各角色密钥不能复用 |

v1 的 `release/catalog/revocation` 阈值**固定为 1**，对应消息各有一个签名槽。根可列出多把同角色公钥以便轮换，但不允许用 `threshold=2` 声称在线双人签署。离线根阈值必须是正安全整数且不超过不同公钥数；推荐配置仍为三取二。解析时拒绝重复指纹、未知引用、跨角色复用以及算法与角色不匹配的根。根转换分别验证旧、新根要求，不能把重复签名计作多票。

浏览器用 `crypto.subtle.digest("SHA-256", …)`，并以固定测试向量实测 `importKey` 与 `verify`。将协议算法显式映射为 WebCrypto 的 `ML-DSA-65`、`SLH-DSA-SHA2-192s`（原始公钥格式 `raw-public`）。某算法原生不可用时，使用**随可信宿主交付**的同算法验签器，可复用现有 `@noble/post-quantum`。验签返回 false 即拒绝，仅“算法不可用”走兼容后端。原生专用策略或两者均不可用时返回 `CRYPTO_UNAVAILABLE`。历史 Ed25519 仅在宿主原有信任链中读取。商店 v1 新签名只接受表中算法。[WebCrypto 扩展规范](https://wicg.github.io/webcrypto-modern-algos/) · [宿主验签器](https://github.com/CyberNova2333/weftale/blob/2b41caa67221bd83e1cc42aaa1f9753e49e573a1/src/shared/signature.ts)

截至本稿核查日，上述新增 WebCrypto 算法的文档仍为 WICG 社区草案，不能据此声称所有浏览器已原生支持。兼容性依据固定向量和目标浏览器实测；错误公钥、格式错误、签名不符或验证异常不得当作“不支持算法”而放行。兼容后端必须预先随可信宿主交付，不能从扩展包或未验证 CDN 临时下载。

根按 `n+1` 连续获取，每次转换须满足旧根和新根的阈值，按不同指纹计数。最终根有效且未过期才接纳在线元数据。定期主动探测下一根，目录头中的版本提示不能限制探测。自愿换开发者密钥后，以新密钥发新版本，旧版本沿用首次发行的证明。退役商店发行密钥的有效旧清单列入根绑定的 `RetiredApprovals`，宿主只对所列完整清单摘要使用该旧公钥。泄露的开发者或发行密钥按吊销规则封禁，替代版本走新审核。目录或吊销密钥泄露时，离线根替换对应角色。根阈值失守须经独立的宿主更新重新引导信任。历史包、根链和验证材料保留供恢复与审计。

目录与吊销分别持久化最高 `(rootVersion, sequence, 对象摘要)`。在同一读写事务中比较最新水位并写入已验证的对象，防止另一标签页的旧响应覆盖新状态。首次启动使用宿主随附的根和序号下限。两个在线对象均须属于当前可信根并达到各自的根下限，吊销序号还须达到目录头指定的下限。常规换根保持序号递增。低序号、同序异文、已过期、签发时间领先可信时钟超过 5 分钟，或明显的本机时钟回拨，均阻止新的安装操作。有效期须为正，目录头最长 24 小时、吊销全集最长 6 小时。网络阻断下的冻结窗口取决于可信时钟与剩余有效期。

若在线密钥泄露并伪造超大序号或虚假封禁，离线根可在换根时指定 `recoveryRevocations`。该字段是同时恢复目录和吊销状态的根授权指令：先在暂存区验证新根及所引全集的摘要、新吊销角色签名、根版本和序号（须等于新根的 `minRevocationSequence`，且至少为 1），再在同一可信存储事务中写入新根、恢复标记、吊销规则全集及其水位，并清除旧目录的已接受对象/序号，以 `minCatalogSequence` 建立新下限。目录没有已接受对象时只能接受新根下序号不低于该下限的首份有效头，随后恢复通常的严格递增/同序同文规则。不得先保存“已接受新根”再下载基线；验证或落盘中断时旧状态保持完整，下一次可重新准备。

恢复只在首次原子接受这一更高根版本时执行，重复递交该根不能再次清除水位，旧根下的超大序号不能灌回新状态。没有 `recoveryRevocations` 的常规换根保留两个角色的既有水位及全部已知封禁，不得重置序号。存档基线只恢复规则与水位，执行前仍须有新根下的新鲜吊销列表和有效目录；日常续签保留所有已知封禁。事故恢复规则须由离线根维护者从独立安全日志重建，只有这条离线授权路径可以纠正伪造封禁。本协议借用 TUF 的角色分离、版本与过期机制，使用 weftale 自己的线格式。[TUF 规范](https://theupdateframework.github.io/specification/latest/)

**互操作校准。** 以下行是测试用 `signed` 正文。按 `revocation` 角色组成的消息长 209 字节，其 SHA-256 为 `13ccbc963b8eb68cc5f2ab9687dcc154ddf71f50fcf3bab69f68a6cd158b63a3`。该摘要供比对编码，验签输入仍为 209 个原字节。

```json
{"entries":[],"expiresAt":"2026-12-04T06:00:00Z","issuedAt":"2026-12-04T00:00:00Z","registry":"weftale.official","rootVersion":1,"schema":1,"sequence":7,"type":"revocation-list"}
```

## 2. PR 提单与 GitHub Actions 发布蓝图

**产物来源的取舍。** 默认接受开发者预构建 ZIP、源码仓与完整 commit。开发者可以使用自己的工具链，PR 检查器只需处理有界数据。代价是源码和二进制的对应关系还需验证。对代码包要求锁文件、依赖清单与可追溯构建材料，高风险代码要求独立复现。另一条路径由 Actions 按维护者登记的 `recipeId`、固定镜像摘要和锁文件构建，便于复现，代价是工具链维护和隔离运行成本。两条路径都须命中开发者预签的 ZIP 摘要。统一构建须固定文件顺序、时间戳、压缩器及包内已签文件的字节。CI 无需开发者私钥。来源相同但字节不同，退回重新审查。

所有来源字段从 `proposal.signed.source` 读取；改变来源必须重新取得发布者签名。签名服务接收的正文与审核快照逐字一致，不能在加签阶段补填 commit、配方、权限或 URL。

### PR Check Workflow

`pull_request` 更新和合并队列 `merge_group` 运行必需检查。将必需工作流绑定至受保护的规则源。校验器从受信基线取得，并把候选提交作为数据。作业默认 `contents:read`、无 secrets、无 OIDC、无生产写权限，使用一次性环境。规则或工作流的 PR 单独审核，不用其改写后的检查器给同一提单放行。[GitHub Actions 安全参考](https://docs.github.com/en/actions/reference/security/secure-use) · [GitHub 仓库规则集](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets)

| 作业 | 从哪里取证 | 合并门槛与输出 |
| --- | --- | --- |
| `validate` | diff、严格 JSON Schema、类型对应的语义规则 | 检查允许路径、操作、大小、字段、真正的 SemVer、命名空间、签名、环境、许可及镜像分发授权。用 GitHub 数字 ID、已登记公钥、历史占位及合并队列检查归属和并发抢注 |
| `acquire` | 签名提案中的长度、SHA-256 与 `source` | 限时限流下载，逐次检查 HTTPS 重定向和解析出的公共地址，连接到已检查的地址并验证 TLS 主机名，禁止 DNS 复查绕过、内网、环回、元数据服务与凭据转发。隔离构建依赖预取并校验锁定摘要，构建禁网、无持久缓存写回、无平台令牌 |
| `inspect` | 与提案摘要相符的 ZIP 及固定版本扫描规则 | 检查实际读入/解出量、文件数、比率、路径、重名、符号链接、隐藏可执行文件。ZIP 仅 store/deflate，拒绝 ZIP64、分卷、加密与嵌套 bundle。机械检查全部文件、内外签名及权限投影，拒绝保留目标。扫描混淆、动态代码、远程 import、恶意特征及已知高危依赖。未判清的结果转人工 |
| `compatibility` | 真实浏览器测试页、目标宿主的能力矩阵、当前快照 | 在 Chromium、Firefox、WebKit 从不同 HTTPS Origin 对镜像的同配置夹具做 GET，测最终响应 MIME、CORS、长度、缓存复验和实际使用的 OPTIONS。上游作为 CI 抓取源时单独记录其 CORS。用候选字节做离线装载预检，代码烟测只在一次性无凭据环境运行。对浏览器声明检查 Node/Tauri 依赖、单文件 ESM、受控 API 及 CSP，另测桌面独占包能被网页筛除 |
| `preview` | 与 PR head SHA 绑定的结构化检查结果 | 在 PR Checks 发布摘要，列出 ID、发布者指纹、版本、两种摘要、字节数、来源 commit、环境、权限与依赖差异、扫描结论、撤架影响。需要置顶评论时，由受信的独立回写作业核对仓库、PR、head 和结果大小，转义文本，只授 `pull-requests:write` |

建议起始上限为浏览器 ZIP 64 MiB、桌面独占 ZIP 256 MiB、单包解压 512 MiB、单文件 64 MiB、10,000 个条目、压缩比 50:1，任一更严的宿主或包内预算优先。超限资源可拆成具名、分别签名的依赖包。CI 对代码扫描附工具与规则版本、SBOM（软件物料清单）、构建输入摘要和报告。这些记录随审核留存。对 PR 更新取消过时的预览，撤销旧批准。合并需要维护者确认本次 head 的摘要及权限差异，代码同 realm、换钥和策略变更需对应 CODEOWNER 复核。

### Release Workflow

1. **取得获准输入。** 受保护分支的 `push` 触发，按合并后的确切 commit 重新验证提案、授权、锁文件和预期摘要。可信的暂存副本可复用，但须重新哈希。缓存缺失时重新抓取或重建，字节有异即停止。合并本身不代表已发布。
2. **归档 ZIP 并加签。** 将核过的 ZIP 作为 `<sha256hex>.zip` 只增上传至对应插件的独立 Release `ext-<id>-release`（单版本只上传 1 个 ZIP，资产达 900 个时预警，接近 1,000 个上限前另行归档或分片）。若同名资产已存在，禁止覆盖或删除，必须流式读回并确认字节长度与 SHA-256 完全一致才视为幂等成功。独立的 `release-signing` 作业只接收已验证的正文、密钥归属和审核记录，使用 `release` 角色 `ML-DSA-65` 加签；**起步态**三个在线角色（`release` / `catalog` / `revocation`）各自独立存放在受分支/工作流/审批规则约束的 **GitHub Protected Environments**，阶段 4 可迁至外部独立隔离签名服务经限定仓库/ref/audience 的 Actions OIDC 鉴权签发。[GitHub Actions OIDC](https://docs.github.com/en/actions/concepts/security/openid-connect)
3. **固定版本与月度账本。** 保存双签清单的确切 JSON 字节，并在发布流水线先预检全部坐标、记下本批提案摘要与最终清单引用，创建每个成员的 `UnitBinding`（同一单元坐标重用时 `archiveHash` 和发布者须一致）及 `bindings/<id>/<version>.json`（`proposalSha256` 等于 `SHA-256(UTF8(JCS(ReleaseProposal)))`）。所有历史绑定与发布水位于按月分桶的受保护 Release `ledger-YYYY-MM` 中只增留痕，达到 900 个资产自动切换 `ledger-YYYY-MM-p2`。相同提案复用原绑定及原签名字节，不同提案占用同一坐标即失败。未进入目录的候选对象不能作为安装入口。
4. **构造和提升快照。** 所有部署 Pages 的工作流共用全局串行并发组 `weftale-shop-pages-deploy`（`cancel-in-progress: false`）。从月度账本及已合并操作增量生成详情、分页、目录、轻量索引与 Astro 静态站。部署前强制对账「月度账本最新水位 == 公网在线水位 < 新分配序号」，并执行**全量不可变只增保留门禁**（核对所有历史 `roots/`、`bindings/`、`units/`、`history/` 与 `objects/sha256/` 100% 逐字节保留，仅允许新增及更新 `head.json`/`revocations.json`）。先将新版签名头写入 `history/` 与月度账本，再通过 `actions/deploy-pages` 整站原子部署。定时续签任务每 2 小时续签 `revocations.json`、每 6 小时在同一运行中合并续签 `head.json`，并配置外部只读探活防止 60 天无提交导致 cron 停用。
5. **刷新与探活。** 跨真实 CDN 从验证 Origin 请求已上线的 `/v1/head.json`、`/v1/revocations.json`、新详情 JSON 与静态页，核对状态码、内容摘要及 `Access-Control-Allow-Origin: *`，再记为发布成功。故障回退时，以最近健康的索引和最新撤架操作重建索引，签发更高序号的头并保留最新吊销下限。公开路径未恢复前暂停进一步推广，客户端按验证结果拒绝不完整快照。

发布状态为 `提单 → 检查通过 → 审核合并 → ZIP/绑定已固定 → 账本与保留门禁通过 → Pages 原子上线 → 探活通过`。检查驳回回到提单，发布中断从幂等资产与永久绑定继续。普通 `yank` 只校验请求签名、归属、已有版本和依赖影响，直接生成新快照。目标历史行设为 `yanked`，移出推荐，拒绝新装和依赖解析，已安装版本可继续使用。紧急吊销经安全维护者独立复核的 PR 与专用快速工作流（`revoke-fast.yml`）签发：直接复用最近已构建的静态前端与不可变对象包，仅重签 `revocations.json`、追加账本并原子部署 Pages，跳过 Astro 重建，不排在大包发布之后。

| 分发位置 | 收益 | 代价与结论 |
| --- | --- | --- |
| GitHub Pages（前端 + `/v1/` 元数据）+ 单插件独立 Release（`ext-<id>-release`） | 纯 GitHub 单栈零额外付费基础设施；Pages 整站原子切换、原生 `ACAO: *` 且无 1 GiB 站点容积焦虑；双端共享同一不可变账本 | **已定型主方案（2026-12-06）。** 因需向同一插件 Release 追加新版本 ZIP，**禁止开启仓库级 Immutable Releases**（已发布不可变发行会以 422 拒绝追加资产），改由「双签 SHA-256 绑定 + CI 幂等读回校验 + GitHub Ruleset 保护 `ext-*-release`/`ledger-*` 标签」保障不可变。因 Releases 302 跳转且无 CORS 头，Tauri 由 Rust 原生直装；Web 由独立信任源直接拉验 Pages 元数据后，经浏览器原生下载 `<a href>` + 信任页本地 ZIP 绑定核验导入。Pages 默认约 10 分钟边缘缓存使吊销端到端收敛窗口为 ~2–13 分钟。[GitHub Pages 文档](https://docs.github.com/en/pages) · [GitHub Releases 文档](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) |
| 自有域名 + R2 等对象存储（可选加速层） | 可控制稳定 URL、CORS、HTTP 缓存、条件写与保留锁，浏览器可直接 `fetch` 大包 ZIP | **保留作为阶段 4 可选浏览器加速镜像。** 若未来部署至 `shop.weftale.cbnv.me/v1/blobs/sha256/<hex>.zip`，历史双签清单无需重签即可解锁 Web 端纯在线直拉。开启 Bucket Locks 后重跑会先返回 `409 ObjectLockedByBucketPolicy` 而非 `412`，须读回精确长度与摘要后才可视作幂等成功；锁规则管理身份须与发布身份隔离。[R2 Bucket Locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/) · [R2 CORS](https://developers.cloudflare.com/r2/buckets/cors/) |
| 只保存上游外链和摘要 | 存储便宜，适合当作来源记录 | 摘要能发现替换，但上游删包、封禁跨域或链接失效都会阻断安装。v1 公开下载地址只指向商店自有 Release / 受控镜像，外链仅留在提单与来源记录 |

## 3. 纯浏览器安装、更新与卸载

商店浏览阶段读取目录与分片；下面从安装意图交给宿主开始。外部意图进入预览，只有受信的本次批准可以继续执行。

```mermaid
sequenceDiagram
    actor U as 用户
    participant H as 宿主可信安装器
    participant D as 静态分发源
    participant L as 宿主侧 OPFS 与 IndexedDB
    participant K as weftale 装载器
    U->>H: 从商店进入指定版本的安装预览
    H->>D: 刷新根链、目录和独立吊销列表
    H->>D: 取详情与闭包清单，核验签名及权限
    H->>U: 展示精确闭包，取得本次安装和必要权限批准
    H->>D: GET 按 SHA-256 命名的 ZIP
    H->>L: 暂存并核对实际长度及整包摘要
    H->>K: 交付本地只读 ZIP，逐单元 inspect 与 guard
    K-->>H: 每个单元的装载结果
    H->>L: 全部成功后事务提交活动指针与回执
    H-->>U: 已启用，或给出具体失败阶段
```

### 跨 Origin 交接

默认是用户手势下的普通 HTTPS 链接，例如 `https://app.example/install#v=1&registry=weftale.official&id=paper.studio-skin&version=1.4.2`。商店从本地配置选择宿主地址，新窗口导航用 `noopener`。URL 的 `v` 对应 `InstallIntent.schema`，接收端补入固定 `type`，可选 `manifestSha256` 只能进一步收窄匹配。宿主只接受已登记 Registry、合法 ID 和精确版本，拒绝重复键、未知参数、超长输入、任意 URL、路径、命令和回跳地址。消费后清除 fragment。链接可由任何站点构造，导航本身不能证明用户同意本次操作，因此外部链接只打开**宿主自己的受信安装预览**，不持久化候选包、不调用 `load/unload`。发布者信任、已有同等能力授权与本次安装、更新或降级的操作批准分别处理。

本次批准由受信宿主界面的真实用户动作产生，绑定 Registry、精确版本/清单摘要、整个依赖闭包、权限摘要、操作类型和配置代次，短时有效且只能消费一次。闭包、权限或目标改变必须重新确认。可把操作确认与首次信任/权限裁决合并为同一张界面。宿主内的可信商店入口可在一次明确操作后执行；独立商店跳转需在宿主确认一次。v1 不通过 URL 传授权票据，也不接收商店声称的“用户已点击”作为批准。后续若需要委托式安装，另行定义受信、限范围的协议。

已嵌入宿主的商店可用 `postMessage`。宿主持有具体窗口句柄，向登记的精确 Origin 发出一次性、至少 128 位随机 challenge。商店校验 `event.origin/source`，用精确 `targetOrigin` 回复 challenge、请求 ID 和同一 `InstallIntent`。宿主也核对 Origin、窗口、消息版本、类型、未使用的 challenge（60 秒有效），消费后销毁。回执仅含请求 ID、状态和公开原因码。窗口关系被隔离或弹窗被拦截时回到 HTTPS 导航。Tauri 可注册 `weftale://install?...` 接收相同字段，外部启动参数经同一解析和信任界面处理。未安装处理程序时保留网页入口。[HTML 跨文档消息](https://html.spec.whatwg.org/multipage/web-messaging.html#crossDocumentMessages)

challenge 仅认证通信上下文并防止消息重放，不授予安装权；后台消息、重复链接、深链启动和同权限旧版本请求都必须经过上述本次批准。可信确认界面不得被商店 iframe 覆盖或嵌入为可点击劫持的确认控件。消息封装及字段见协议类型中的 `InstallChallengeMessage`、`InstallIntentMessage` 和 `InstallResultMessage`；所有消息严格拒绝未知字段。

商店、分发源、宿主外壳、宿主独立信任页各有不同权限。Web 安装器将根、水位、授权、事务和校验过的字节保存在**固定的宿主可信 Origin 和存储分区**，外壳经受限桥取只读包。优先沿用既有独立信任页边界。始终从同一顶层宿主站点进入，遇到第三方存储分区限制时打开顶层宿主入口。商店域只缓存展示数据。桌面将相同协议映射到原生暂存与信任存储。[WHATWG Storage](https://storage.spec.whatwg.org/)

### Fetch 与验签顺序

| 资源 | HTTP 契约（GitHub Pages / Release） | 客户端规则 |
| --- | --- | --- |
| Pages `head.json`、`revocations.json` | GitHub Pages 默认响应头（约 `max-age=600`，支持条件协商与 ETag，自带 `Access-Control-Allow-Origin: *`） | 安装、更新、回滚、重新启用前由可信端（Web 独立信任源 / Tauri Rust）在线复验。简单 CORS 请求用 `cache: 'no-cache'`，**禁止客户端手动附加 `If-None-Match` 或自定义请求头以免触发 CORS 预检失败**。仍检查签名、序号、时钟与到期时间 |
| Pages 摘要 JSON、版本根与历史记录 | GitHub Pages 原生 `Access-Control-Allow-Origin: *`、`application/json` | `mode: 'cors'`、`credentials: 'omit'`、`redirect: 'error'`、`cache: 'force-cache'`。解析前先校验精确字节长度与 SHA-256。固定根版本尚不存在时的 404 禁止长期负缓存 |
| Release ZIP 归档（`ext-<id>-release/<sha256hex>.zip`） | `github.com` 302 重定向至 GitHub 资产存储域，不提供 `Access-Control-Allow-Origin: *` | **Tauri 原生端**：Rust 校验跳转域名白名单后下载，核验字节长度与 `Manifest.artifact.sha256`。<br>**纯浏览器 Web 端**：不经 `fetch` 跨源抓包，改由浏览器原生下载 `<a href>` 后交由独立信任页核验本地字节精确命中 `Manifest.artifact.sha256` 与每单元 `archiveHash`（若阶段 4 在 `shop.weftale.cbnv.me/v1/blobs/` 接入带 `ACAO: *` 与零重定向的加速镜像，可直接改为 CORS `fetch`） |

下载契约以真实浏览器跨 Origin 对 `shop.weftale.cbnv.me/v1/` 的简单 `GET` 与真实原生端对 Release 的下载为判据，避免依赖预检或服务端探测替代表现。[Fetch CORS 协议](https://fetch.spec.whatwg.org/#http-cors-protocol) · [HTTP 缓存](https://www.rfc-editor.org/rfc/rfc9111)

1. 从内置根验证当前根、目录头和吊销列表。沿头中 `index` 的摘要和长度逐层验证固定快照。在详情中要求精确版本为 listed，意图携带的清单摘要须相等。各层的 ID、版本、环境与宿主范围须和对应清单一致。依赖每条边都做相同校验。
2. 从受信引用取 `Manifest`，核对 ID、版本和双签。发行签名须出自当前角色或命中根冻结的历史清单。开发者公钥须与正文和签名指纹一致。用已验证数据计算权限差异、执行类型和依赖传递权限，在受信界面取得所需授权。环境不符或必需能力不可用时停止。可选能力缺失的影响逐项提示。
3. 取得 ZIP 字节：Tauri 原生直接流式下载 Release 归档并按 `artifact.bytes` 限流；纯浏览器在信任确认页取得用户选择的已下载原生 ZIP（或命中阶段 4 加速镜像时直接抓包），超过清单长度或本地上限立即终止。v1 浏览器按有界包一次一个使用 `SubtleCrypto.digest`，该 API 要求完整输入；ZIP 校验精确长度与 `artifact.sha256` 成功后才交给解包器。[WebCrypto digest](https://www.w3.org/TR/webcrypto/#SubtleCrypto-method-digest)
4. 将本地不可变快照适配为 `{form:"zip", source}` 的随机读接口。按宿主预算遍历条目，核对原生清单、逐文件摘要、包内签名、档位、单元投影与宿主 trust/guard。归档中的单文件 ESM 由宿主既有执行路径从已验字节装载。插件不从 CDN 动态 import，禁止未绑定的远程模块、安装脚本和新的代码源。数据、资源及必需依赖的准入同样逐项检查。
5. 在装载前、用户裁决返回后和提交指针前重检最新已知吊销、配置代次与权限。若 guard 内部等候用户答复，须把复核接在执行模块的第一条指令之前。漫长下载或签名列表已过刷新窗口时重新在线复验。本次操作批准与权限批准只覆盖展示过的精确闭包、发布者及权限；依赖、目标、操作类型或权限变化须再次裁决。最终指针事务也须比较已验证的根/吊销/配置安全代次，竞争更新则停止提交并重验。宿主返回的拒绝码传回安装器，只有完整装载成功才标记启用。

### 本地状态机

OPFS 适合保存按摘要复用的大文件和随机读 ZIP。IndexedDB 适合活动指针、依赖锁、引用计数、水位及事务日志。OPFS 不可写时，可在同一可信 Origin 的 IndexedDB 分块存 Blob，用相同的最终摘要与提交语义。用 `storage.estimate()` 做预估、按需申请 `persist()`。配额不足、私密模式限制或系统清理后缺件均显示实际状态。已清除的字节须重下重验。[File System Standard](https://fs.spec.whatwg.org/) · [IndexedDB 事务](https://www.w3.org/TR/IndexedDB/)

| 转换 | 提交点、失败与恢复 |
| --- | --- |
| `请求 → 已解析 → 待授权 → 暂存 → 已校验` | 记录安装意图与基准 generation。ZIP 写唯一暂存名，关闭并回读核验后加完成标记。IndexedDB 只引用已完成对象。磁盘满、下载中断或签名失败均不改变活动版本 |
| `已校验 → 激活中 → 活动` | 由可信执行协调器在整个副作用区间持同一安装图的 Web Lock，预记旧图、候选图、generation 和安全代次，通知其它活动上下文暂停并收到确认。每个 `load/unload`、模块求值与作用域挂载均经同一串行入口核验执行所有权；不得强夺仍有活动执行者的锁。更新时逆序卸载冲突旧单元，再按拓扑序调用 `load`，检查 bundle 的每一个 `LoadOutcome`。全成功才在一个 IDB 事务比较 generation、执行所有权和安全代次，交换活动图、回执和引用计数 |
| `激活失败 / 崩溃 → 恢复` | 中途失败逆序卸载本次已加载的单元，安全时重装旧图。重启按已提交指针和日志重建，拒绝陈旧 generation、安全代次及未提交事务写入，回收无引用暂存。OPFS 与 IDB 没有跨库原子提交。靠先持久化不可变字节、最后提交指针消除半安装可见性 |
| `活动 → 更新 / 回滚` | 并排保留最近一个可回退闭包。主动回滚按新安装校验旧版本的当前状态、完整闭包、权限和数据兼容性，保留最新安全水位。恢复期间如旧包已吊销、已有不可逆数据迁移或状态无法重建，则停用并显示原因。包指针回退不能撤销扩展已做的外部操作 |
| `活动 → 卸载 / 隔离` | 卸载前列出反向依赖，阻止破坏仍依赖的根，或经确认成组卸载。逆序 `unload`，撤销能力、解绑作用域、提交新图并回收零引用包。默认保留用户存档。可清理数据由用户另行决定，遵守 `persistence`。紧急隔离优先撤权、停止加载并通知所有活动宿主上下文 |

**租约不等于执行互斥。** IDB 租约及 fencing token 可以阻止陈旧数据库写入，不能阻止冻结页面恢复后先执行模块再输掉 CAS。没有 Web Locks 或无法安全暂停旧上下文时，v1 只准备候选图，拒绝热切换，在确认单一、干净执行上下文的下次启动处理。若后续实现租约回退，必须由实际执行协调器在每项运行态副作用前拒绝陈旧代次，并证明不存在检查后所有权转移的竞态，才可启用。最终指针 CAS 不替代这项证明。[Web Locks](https://www.w3.org/TR/web-locks/) · [IndexedDB](https://www.w3.org/TR/IndexedDB/)

每次启动或恢复**商店托管的安装图**时先检查缓存和安全水位。前台在线每 5 分钟及重新联网时复验吊销，命中即持久化封禁并停用受影响闭包。建议目录头有效 24 小时、每 6 小时续签。吊销列表有效 6 小时、每小时续签，续签也增加序号。离线只允许已提交且仍满足有效根和新鲜吊销列表的商店闭包继续或恢复运行，到期暂停。离线浏览、卸载与保留数据仍可用。该策略不追溯改变框架内置单元及独立手动导入流程的离线契约；商店图不得在失败后自动改走手动导入或其它来源来规避吊销。离线或被系统挂起的页面只能在到期检查或下次恢复时执行封禁，无法承诺实时远程停机。

## 4. 供应链与宿主安全边界

| 风险 | 商店 Actions 与维护者负责 | 浏览器及桌面宿主负责 |
| --- | --- | --- |
| 审核后替换 Release 资产、镜像损坏 | 固定提案、ZIP 与审核 commit。读回校验，永久绑定，保护保留锁及备份 | 自带信任根，从当前目录验证到精确 ZIP，重新计算长度、摘要、签名及逐文件表 |
| PR 修改构建脚本或污染 CI 缓存 | 外部 Action 锁定核准的完整 commit SHA，工具镜像锁 digest。获取/分析与签名/发布使用不同作业、身份和临时环境。禁止 `pull_request_target` 或特权 `workflow_run` 检出并执行 PR head，预览结果只按有界数据读取 | 宿主不执行构建、包管理器安装钩子或预览产物 |
| 依赖投毒、同名抢注、间接扩大权限 | 归属登记与首发占位。解析和固定传递依赖，核 SBOM、锁文件、来源及声明差异。保护新 owner、签名角色和工作流的变更 | 从已签快照逐边验证，显示整个闭包的新增权限，遵守宿主能力和信任策略。拒绝环、未授权发布者和被封禁的依赖 |
| 路径逃逸、资源耗尽、跨档位装载 | 解包预算、保留路径与宿主 RPM 检查，核对类型、写边与归档中的事实 | 本地重做相同检查，拒绝修改大插件、RPM、内置包和安全界面。遵守每个实际单元的 guard 结果及用户裁决。[宿主热更新限制](https://github.com/CyberNova2333/weftale/blob/2b41caa67221bd83e1cc42aaa1f9753e49e573a1/src/shared/hotfix-guard.ts) |
| 合法签名的恶意代码或签后发现漏洞 | 分别保管发布与吊销密钥，独立值班通道，按版本/摘要/密钥签发阻断 | 比较新鲜吊销全集，撤销会话授权、停止受影响单元和依赖它的活动图，使其它标签页重新检查已提交的隔离状态 |
| 旧目录重放、混用索引、冻结更新 | 签发短有效期元数据。目录的全链路引用均含长度和摘要。安全提示走独立发布通道 | 分角色水位、当前根、到期与当前时钟一并检查。目录头的吊销下限仅是最低要求，任何更高有效吊销立即生效 |

**签名主体的选择。** 仅开发者签名能证明来源，无法表达商店对命名空间和本次内容的审核。仅商店签名便于安装，但商店持钥者可以冒充任意作者。推荐双签同一正文，代价是一次额外的 ML-DSA 验签，以及轮换时保留公钥和历史审批记录。商店签名确认经过审核的发行绑定。用户是否信任该发布者、是否同意其能力，仍由宿主决定。商店公钥不自动加入 weftale 的官方发布者信任名单。

**代码的真实权限。** 保留数据包和资源包的声明式路径。隔离 codec 走现有不透明源 iframe 与专用 Worker，宿主通过有界消息代理获准能力。普通 Plugin/Mod 与框架可处于同一 JavaScript realm，声明的 `caps` 无法全面限制任意 JS。将 `trusted-realm` 作为单独的高信任裁决，仅在宿主允许的发布者、人工代码审核与用户明确批准均成立时启用。条件不足时显示 `TRUSTED_REALM_REQUIRED`。包不得自选较低的执行级别，宿主依据实际清单及注册位复算。运行中的同 realm 代码被紧急吊销时，隔离记录要写入独立信任源，并要求结束受影响的执行上下文、从干净外壳重启。[宿主准入与已知限制](https://github.com/CyberNova2333/weftale/blob/2b41caa67221bd83e1cc42aaa1f9753e49e573a1/src/core/kernel/README.md)

**吊销判定。** 每条规则立即生效，所有选择器取并集。ID 和版本同时比对外层包及每个内嵌单元。命中 ZIP 或任一单元摘要阻断整个归档，密钥规则作用于相应角色。必需依赖命中则停用依赖它的根。可选依赖须先移出锁图并重验剩余闭包，才可降级恢复。规则跨续期累积，`ruleId` 唯一、内容固定。新列表不得退回已经接受的封禁。根恢复时应从受保护的安全日志重建。包的严重漏洞宜吊销精确版本或受影响区间，以便修复版重新审核。现有宿主官方名单的撤销主要影响新装载。上述运行态处置是商店安装器必须补上的能力。

**可见失败。** 安装器应分别报告 `UNSUPPORTED_ENV`、`CRYPTO_UNAVAILABLE`、`METADATA_EXPIRED`、`METADATA_ROLLBACK`、`HASH_MISMATCH`、`SIGNATURE_INVALID`、`REVOKED`、`PERMISSION_DENIED`、`DEPENDENCY_CONFLICT` 或 `STORAGE_FULL`，附阶段、包坐标和可核对的指纹或吊销规则 ID。网络失败可重试，验签或摘要失败只重取同一坐标允许的字节，禁止回退到任意镜像或旧算法。宿主自有 `GUARD_*` 等原因码原样附带。

**工程密码边界。** 统一 CLI 工具从同一受控配置选算法、角色和密钥，能展示完整公钥指纹、对测试向量自检和演练轮换。**起步态** `release`/`catalog`/`revocation` 三把独立 `ML-DSA-65` 在线密钥分置在三个 **GitHub Protected Environments**（限定 `main` 分支、指定工作流、`release`/`revocation` 设审批，存在仓库/组织管理员边界）；阶段 4 迁往外部隔离签名服务时，服务须实际支持所选参数集。受控自建服务端点限定 TLS 1.3 密钥交换 `X25519MLKEM768`；使用 SSH 的受控维护链路限定 `mlkem768x25519-sha256`（均保留 X25519 分量）。网页 Fetch 无法指定 TLS 组，可控入口须以握手策略强制并验证拒绝仅支持传统组的客户端。**外部平台能力缺口显式登记**：GitHub Pages（Fastly）、GitHub Releases CDN 的 TLS 组策略、GitHub Git/SSH 算法、GitHub Actions OIDC 令牌签发以及浏览器 Web PKI 证书由外部平台决定（另：2026-12-04 实测 Edge/Chromium 158 尚不支持原生 `SLH-DSA-SHA2-192s` WebCrypto，须使用可信宿主预置的 `@noble/post-quantum` 兼容适配器）；这些边界记入发布审核台账，发行包与元数据完整性和真实性始终由本协议后量子签名独立担保。[TLS 混合密钥交换](https://datatracker.ietf.org/doc/html/rfc10024) · [SSH 混合密钥交换](https://datatracker.ietf.org/doc/html/rfc10042) · [Cloudflare PQC 能力说明](https://developers.cloudflare.com/ssl/post-quantum-cryptography/pqc-support/)

## 5. 前端静态接口与定型技术栈

### 端点和查询

元数据 URL 相对商店静态源 `https://shop.weftale.cbnv.me`。分类、搜索、宿主环境和语言偏好都作为客户端状态。首次展示只需头与轻量索引两个 GET，推荐卡通过目录头的摘要引用认证。Astro 7 SSG 在构建时验签并预渲染中英双语静态 HTML（`zh-CN` / `en`）；浏览器打开后由交互岛复用 [`src/protocol/index.mjs`](../src/protocol/index.mjs) 对 `/v1/head.json` 与 `/v1/revocations.json` 执行实时验签，及时阻断构建后新吊销的版本。过期或尚未验签的本地视图仅显示为浏览缓存，安装入口始终交回宿主复核。

| 方法及路径 / 位置 | 对象或读取模式 |
| --- | --- |
| `GET /v1/head.json` | 验签后得到 `index`。一次浏览查询固定此引用，新头出现时整批切换 |
| `GET /v1/objects/sha256/<hex>.json` | 按 `JsonRef` 读取。首页取 `CatalogIndex.featured`。浏览更多取 `directory → page.items`。精确 ID 按目录区间二分定位。卡片的 `detail → versions[].manifest` 供详情或安装使用 |
| `GET /v1/revocations.json` | 独立签名全集。UI 标出已阻断版本并禁用安装入口，宿主自行再验 |
| `GET /v1/roots/<n>.json` | 从已信任的一代逐代升级根。退役发行密钥的允许集合也以 `JsonRef` 获取 |
| `ext-<id>-release/<sha256hex>.zip`（或阶段 4 `/v1/blobs/sha256/<hex>.zip`） | 命中兼容性与安全门槛后按双签 `Manifest` 取得（Tauri 原生直拉；纯浏览器受管下载并本地核验摘要）。列表、搜索无须取包或代码 |
| `GET /v1/bindings/<id>/<version>.json`、`/v1/units/<id>/<version>.json`、`/v1/history/<role>/<rootVersion>/<seq>.json` | 审计、月度账本对账及故障调查。用户安装仍须满足当前签名快照中的状态与吊销检查 |

**索引取舍。** 单文件目录实现简单，小规模时也能一次全文搜索。包数增长后每次更新会导致客户端下载全部历史、权限和签名。推荐主索引最多 12 张精选卡，附目录引用，规范 JSON ≤32 KiB。目录按 ASCII ID 升序记录不重叠的闭区间。卡片页同序，只在某页超过 128 KiB 时局部分裂，复用其它页的区间和摘要。每个 ID 的详情独立存放，版本按 SemVer 降序，保留撤架行。CI 校验区间覆盖、唯一 ID、首页与分页预算，以及精选卡和详情引用的一致性。

**查询语义。** 分类/类型/环境组内取并集、组间取交集，多个标签要求全部命中。分类、标签和类型使用卡片展示版本的字段，优先选最新 listed 稳定版，其次最新 listed 预发行版。全撤架后保留最新历史行供精确 ID 查询，并设 `listed=false`。`latestStable` 无候选时为 `null`，`environments` 取所有 listed 版本的并集。判断宿主版本和环境是否同时满足，须在详情中找到同一条相容的 listed 记录。

**纯前端搜索。** 查询时渐进获取卡片页，Worker 索引 ID、名、标签和短描述。展示数据用纯文本，搜索副本做 Unicode NFKC、大小写折叠、中文双字片段与拉丁词切分，单字查询用子串匹配。完整 ID、名称前缀、片段相似度依次优先，同分按 ID 排序。首批页先显示已有命中及覆盖页数，读完全部页才可宣告全库无结果。按分片摘要缓存搜索数据，切换快照时复用同摘要页。

**定型前端方案（2026-12-06）：Astro 7（`7.4.x`）纯静态输出（`output: 'static'`）+ 原生 TypeScript 轻量交互岛 + 首版完整中英双语（`zh-CN` / `en`）。** SSG 在构建期预渲染双语详情与审计页并记下目录头；浏览端交互岛按需加载并调用 `src/protocol/index.mjs` 复核当前头与吊销列表，搜索由专用 Web Worker 执行。商店导航、四档说明、风险提示与审计标签完整中英双语；扩展作者填写的标题、简介与理由保留原文不做机翻。视觉体系对齐 `weftale` `DESIGN.md`（Primer Tactile 质感系统、昼夜及质感/简约切换、`<meta>` CSP 边界）。完整设计见 [GitHub Pages 架构设计](github-pages-architecture.md#6-astro-7-中英双语商店前端设计zh-cn--en)。[Astro 文档](https://docs.astro.build/en/concepts/islands/)

### 首版验收条件

| 场景 | 可观察的通过条件 |
| --- | --- |
| 全新浏览器、商店与宿主跨 Origin、无本地工具 | 从推荐卡触发安装一个双端资源包（Pages 跨源直验元数据，经浏览器原生下载或阶段 4 加速镜像取得 ZIP 后由可信宿主核对精确摘要；Tauri 端一键直拉），持久化、装载成功，刷新后可从本地恢复。桌面独占包在网页清楚标示 |
| 原生验签与宿主兼容验签器 | 同一正确向量、错误角色、改一字节、非规范编码分别得到相同预期。两种验签器均不可用时明确停止 |
| 上游替换资产、重复发布、两个发布竞争 | 不同字节无法通过已审核摘要。同一提案重跑复用原绑定，同名 Release 资产只增核验。客户端可见的每一版头均能完整解析。Pages 跨 Origin 简单 GET 与 Release 下载均可用 |
| 吊销、过期、离线与重放 | 缓存包和旧推荐都无法使被封禁版本重新装载。全新设备依靠签名有效期和内置下限，已有设备也拒绝低序号/同序异文。过期时显示停用原因 |
| 存储不足、两标签页竞争、组合包部分失败 | 活动指针只出现完整闭包。回收暂存或重启后恢复上次有效图，已吊销旧版保持隔离。已保存用户数据仍可恢复 |
| 同 realm 代码与权限扩大 | 用户能看到实际权限变化，拒绝后候选版本未激活。商店通过 PR、外层双签、历史个人信任，均不能单独授权新增风险 |
| 第三方导航、后台消息、重复链接与旧版本请求 | 无本次宿主批准时只出现预览，不持久化候选包、不发生 `load/unload`。变更精确闭包后原批准不可复用；challenge 不能代替批准 |
| 冻结页面、租约过期、新事务接管、旧页恢复 | 检查实际模块求值、`load/unload` 与能力注册，陈旧执行者均不得产生副作用；无法保障时明确延迟至干净启动，不只检查最终指针 |
| 根事故恢复与最大序号 | 目录和吊销分别被推进到最大安全整数后，可由离线根恢复；基线准备中断不留下半新根，同根重放不二次清零，旧根高序号不能覆盖新状态 |
| 来源与类型约束 | 只改 source commit/配方即使 ZIP 不变，也不能通过原开发者签名。在线阈值 2、Mod 隔离 codec、跨包重复活动单元在执行前拒绝 |

这些均是**实施验收条件**。本轮文稿、类型检查与密码学字节复算的实际结果单独记录在[设计复核记录](design-review.md)；尚未实现的安装器、CDN 和 Actions 不宣称已通过验收。
