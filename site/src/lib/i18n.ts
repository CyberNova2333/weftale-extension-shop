import taxonomy from '../../../policy/taxonomy/categories.json';

export type Locale = 'zh' | 'en';

export const LOCALES: readonly Locale[] = ['zh', 'en'];

export const HTML_LANG: Record<Locale, string> = {
  zh: 'zh-CN',
  en: 'en',
};

export const CATEGORY_LIST = taxonomy.categories;

export interface CategoryInfo {
  id: string;
  label: { 'zh-CN': string; en: string };
  description: { 'zh-CN': string; en: string };
}

export function getCategoryLabel(categoryId: string, locale: Locale): string {
  const found = (CATEGORY_LIST as CategoryInfo[]).find(c => c.id === categoryId);
  if (!found) return categoryId;
  return locale === 'zh' ? found.label['zh-CN'] : found.label.en;
}

export function getCategoryDescription(categoryId: string, locale: Locale): string {
  const found = (CATEGORY_LIST as CategoryInfo[]).find(c => c.id === categoryId);
  if (!found) return '';
  return locale === 'zh' ? found.description['zh-CN'] : found.description.en;
}

/**
 * 在 /zh/... 与 /en/... 之间切换时保留完整后续子路径。
 */
export function switchLocalePath(pathname: string, targetLocale: Locale): string {
  const clean = pathname || '/';
  const replaced = clean.replace(/^\/(zh|en)(?=\/|$)/, `/${targetLocale}`);
  if (replaced !== clean) return replaced;
  return `/${targetLocale}/`;
}

export interface ShopMessages {
  brandName: string;
  brandTagline: string;
  skipToContent: string;
  nav: {
    home: string;
    browse: string;
    trust: string;
    publish: string;
    backToWeftale: string;
    menuOpen: string;
    langSwitchLabel: string;
    targetLangText: string;
  };
  controls: {
    themeToDark: string;
    themeToLight: string;
    modeTactile: string;
    modeSimple: string;
    switchToSimple: string;
    switchToTactile: string;
    copy: string;
    copied: string;
    copyFailed: string;
  };
  demoBanner: {
    badge: string;
    text: string;
  };
  trustBar: {
    checking: string;
    verified: (rootVersion: number, catSeq: number, revSeq: number) => string;
    cryptoUnavailable: string;
    offline: (catSeq: number, revSeq: number) => string;
    expired: string;
    invalid: (code: string) => string;
    handoffBlockedNote: string;
  };
  kinds: Record<'datapack' | 'resourcepack' | 'plugin' | 'mod' | 'bundle', {
    label: string;
    short: string;
    description: string;
  }>;
  environments: Record<'browser' | 'desktop', string>;
  executionTiers: Record<'data' | 'isolated-codec' | 'trusted-realm', {
    badge: string;
    summary: string;
  }>;
  home: {
    pageTitle: string;
    pageDesc: string;
    heroTitle: string;
    heroLead: string;
    searchPlaceholder: string;
    searchButton: string;
    browseAll: string;
    allExtensionsTab: string;
    shelfTitle: string;
    shelfViewAll: string;
    shelfEmptyTitle: string;
    shelfEmptyDesc: string;
    shelfEmptyBrowseCta: string;
    shelfEmptyPublishCta: string;
    verifyPlateTitle: string;
    verifyPlateRoot: string;
    verifyPlateCatalog: string;
    verifyPlateRevocation: string;
    verifyPlateExpires: string;
    verifyPlateListedCount: string;
    verifyPlateLink: string;
    trustFooterToggle: string;
    tiersHeading: string;
    categoriesHeading: string;
    envHeading: string;
    featuredHeading: string;
    featuredNote: string;
    noFeatured: string;
  };
  browse: {
    pageTitle: string;
    pageDesc: string;
    heading: string;
    lead: string;
    allTab: string;
    searchLabel: string;
    searchPlaceholder: string;
    sortLabel: string;
    sortRelevance: string;
    sortNameAsc: string;
    sortIdAsc: string;
    viewListLabel: string;
    viewGridLabel: string;
    filtersHeading: string;
    categoryGroup: string;
    kindGroup: string;
    envGroup: string;
    tagGroup: string;
    otherOptionsGroup: string;
    includeUnlistedLabel: string;
    resetFilters: string;
    clearAllBtn: string;
    activeFiltersLabel: string;
    shardProgressLoading: (scanned: number, total: number, matched: number) => string;
    shardProgressDone: (total: number, matched: number) => string;
    shardFallbackSsg: (count: number) => string;
    noResults: string;
    unlistedBadge: string;
    latestStable: string;
    noStableVersion: string;
    viewAudit: string;
  };
  detail: {
    backToBrowse: string;
    breadcrumbBrowse: string;
    listedVersion: string;
    yankedVersion: string;
    revokedVersion: string;
    yankedReasonLabel: string;
    revokedBannerTitle: string;
    revokedRuleLabel: string;
    revokedReasonLabel: string;
    revokedNoticeLabel: string;
    auditPlateTitle: string;
    manifestDigestLabel: string;
    zipDigestLabel: string;
    zipSizeLabel: string;
    publisherLabel: string;
    publisherKeyIdLabel: string;
    dualSigLabel: string;
    dualSigValue: string;
    sourceRepoLabel: string;
    sourceCommitLabel: string;
    sourceModeLabel: string;
    sourcePrebuilt: string;
    sourceBuild: string;
    lockfileDigestLabel: string;
    unitsHeading: string;
    unitDirLabel: string;
    unitTargetLabel: string;
    unitArchiveHashLabel: string;
    unitEntryLabel: string;
    unitIrLabel: string;
    permissionsHeading: string;
    permCaps: string;
    permOptional: string;
    permRequired: string;
    permRegisters: string;
    permHooks: string;
    permIntercepts: string;
    permIsolateProvides: string;
    permInvokes: string;
    permFlagNamespaces: string;
    permPersistence: string;
    permNone: string;
    depsHeading: string;
    depsEmpty: string;
    depsOptional: string;
    depsRequired: string;
    versionsHeading: string;
    handoffTitle: string;
    versionSelectLabel: string;
    hostOriginLabel: string;
    hostOriginHint: string;
    hostSaveBtn: string;
    hostResetBtn: string;
    hostSavedMsg: string;
    hostErrorInvalid: string;
    openInWebBtn: string;
    downloadZipBtn: string;
    downloadHintWeb: string;
    openInDesktopBtn: string;
    desktopOnlyNotice: string;
    revokedDisableReason: string;
    yankedNotice: string;
    unverifiedDisableReason: string;
    liveMismatchReason: string;
    hostUnwiredNotice: string;
    challengeAwaiting: string;
    challengeInstalled: string;
    challengeCancelled: string;
    challengeFailed: (code: string) => string;
    hostRangeLabel: string;
    licenseLabel: string;
    categoryLabel: string;
    tabOverview: string;
    tabVersions: string;
    tabAudit: string;
    compatibilityCardTitle: string;
    packageIdLabel: string;
    environmentsLabel: string;
    selectVersionBtn: string;
    selectedVersionBtn: string;
    customHostSummary: string;
    byPublisher: (name: string) => string;
  };
  trust: {
    pageTitle: string;
    pageDesc: string;
    heading: string;
    lead: string;
    rootsHeading: string;
    rootVersion: string;
    rootIssuedAt: string;
    rootExpiresAt: string;
    rootThreshold: string;
    rootFloors: string;
    rootKeysHeading: string;
    roleKeysHeading: string;
    roleRelease: string;
    roleCatalog: string;
    roleRevocation: string;
    retiredKeysHeading: string;
    noRetiredKeys: string;
    revocationsHeading: string;
    revocationsEmpty: string;
    revColRuleId: string;
    revColReason: string;
    revColSelector: string;
    revColNotice: string;
    revColIssuedAt: string;
    cliHeading: string;
    cliDesc: string;
    boundaryHeading: string;
    boundaryText: string;
  };
  publish: {
    pageTitle: string;
    pageDesc: string;
    heading: string;
    lead: string;
    zeroCloneHeading: string;
    zeroCloneDesc: string;
    downloadCliBtn: string;
    downloadShaBtn: string;
    cliVerifyLabel: string;
    sparseCloneSummary: string;
    stepsHeading: string;
    step1Title: string;
    step1Desc: string;
    step2Title: string;
    step2Desc: string;
    step3Title: string;
    step3Desc: string;
    validatorHeading: string;
    validatorDesc: string;
    dropzoneHint: string;
    chooseFileBtn: string;
    textareaLabel: string;
    textareaPlaceholder: string;
    validateBtn: string;
    clearBtn: string;
    resultIdle: string;
    resultPassTitle: string;
    resultFailTitle: string;
    checkCanonical: string;
    checkSchema: string;
    checkSignature: string;
    checkPolicy: string;
    sigSkippedForYankNote: string;
    submitPanelTitle: string;
    submitPanelDesc: string;
    submitPanelWarnCrypto: string;
    copyCanonicalBtn: string;
    openGithubNewBtn: string;
    submitCliCmdLabel: string;
  };
  revocationReasons: Record<'malware' | 'vulnerability' | 'key-compromise' | 'integrity', string>;
  footer: {
    summary: string;
    trustLink: string;
    publishLink: string;
    browseLink: string;
  };
}

export const MESSAGES: Record<Locale, ShopMessages> = {
  zh: {
    brandName: 'Weftale 扩展商店',
    brandTagline: '官方扩展市场 · ML-DSA-65 双签认证',
    skipToContent: '跳到正文',
    nav: {
      home: '首页',
      browse: '发现扩展',
      trust: '安全透明',
      publish: '发布扩展',
      backToWeftale: '返回 Weftale',
      menuOpen: '打开导航菜单',
      langSwitchLabel: 'Switch to English',
      targetLangText: 'English',
    },
    controls: {
      themeToDark: '切换到深色模式',
      themeToLight: '切换到浅色模式',
      modeTactile: '质感模式',
      modeSimple: '简约模式',
      switchToSimple: '切换到简约模式',
      switchToTactile: '切换到质感模式',
      copy: '复制',
      copied: '已复制',
      copyFailed: '复制失败',
    },
    demoBanner: {
      badge: '演示快照预览',
      text: '当前站点由合成演示扩展与本地静态快照生成，不包含线上真实发行 ZIP。',
    },
    trustBar: {
      checking: '正在执行本地 ML-DSA-65 实时验签…',
      verified: (rootVersion, catSeq, revSeq) =>
        `实时验签通过 · 根 v${rootVersion} · 目录 #${catSeq} · 吊销 #${revSeq}`,
      cryptoUnavailable: '原生 ML-DSA-65 验签不可用，仅显示静态缓存（高风险在线一键安装已禁行，请交由宿主确认）',
      offline: (catSeq, revSeq) =>
        `未能获取最新在线头（浏览构建快照 · 目录 #${catSeq} · 吊销 #${revSeq}）`,
      expired: '在线目录或吊销列表已过期，已锁定在线安装交接，请核查网络或安全透明中心。',
      invalid: (code) => `在线元数据验签未通过 (${code})，已拦截安装交接。`,
      handoffBlockedNote: '当前状态未完成实时验签，在线一键安装入口已锁定。',
    },
    kinds: {
      datapack: { label: '数据包', short: 'Datapack', description: '纯数据叙事脚本、设定与章节扩展' },
      resourcepack: { label: '资源包', short: 'ResourcePack', description: '界面皮肤、立绘音频与本地化资源' },
      plugin: { label: '插件', short: 'Plugin', description: '隔离解码器与受控功能扩展单元' },
      mod: { label: 'Mod', short: 'Mod', description: '深层同 Realm 脚本或工作台改造单元' },
      bundle: { label: '分发包', short: 'Bundle', description: '组合多个叙事单元与资源单元的分发归档' },
    },
    environments: {
      browser: '浏览器兼容',
      desktop: '桌面独占 / Tauri',
    },
    executionTiers: {
      data: {
        badge: '纯数据 Data',
        summary: '仅声明式资源或叙事 IR 数据，无任意可执行 JS 代码。',
      },
      'isolated-codec': {
        badge: '隔离翻译器 Isolated Codec',
        summary: '运行在独立不透明源沙箱与专用 Worker 内，能力经宿主代理裁决。',
      },
      'trusted-realm': {
        badge: '同 Realm 高信任 Trusted Realm',
        summary: '与宿主处于同 JS 执行域，权限表仅供参考与 Diff，须人工审核与本次确认后方可启用。',
      },
    },
    home: {
      pageTitle: 'Weftale 扩展商店',
      pageDesc: '发现、搜索并安装经过后量子 ML-DSA-65 双签认证的 Weftale 剧情包、皮肤、插件与 Mod。',
      heroTitle: '发现适合你的 Weftale 扩展',
      heroLead: '浏览经过开发者与商店 ML-DSA-65 双重签名验证的剧本、主题、功能插件与工坊改造单元。',
      searchPlaceholder: '搜索扩展名称、关键词、ID 或标签…',
      searchButton: '搜索扩展',
      browseAll: '发现全部扩展',
      allExtensionsTab: '全部扩展',
      shelfTitle: '精选推荐',
      shelfViewAll: '探索全部扩展',
      shelfEmptyTitle: '商店货架已就绪，等待首批扩展上架',
      shelfEmptyDesc: '当前正式线上目录中尚未收录扩展归档。欢迎发布你的第一款剧情包、界面皮肤或脚本插件。',
      shelfEmptyBrowseCta: '浏览目录与分片机制',
      shelfEmptyPublishCta: '提交扩展作品',
      verifyPlateTitle: '商店签名与信任状态',
      verifyPlateRoot: '可信根版本',
      verifyPlateCatalog: '目录序号',
      verifyPlateRevocation: '吊销序号',
      verifyPlateExpires: '列表有效期至',
      verifyPlateListedCount: '在架扩展',
      verifyPlateLink: '安全透明中心',
      trustFooterToggle: '展开实时校验摘要与 Head SHA-256',
      tiersHeading: '按扩展档位探索',
      categoriesHeading: '按分类领域浏览',
      envHeading: '按运行宿主筛选',
      featuredHeading: '精选扩展',
      featuredNote: '由签名目录认证收录',
      noFeatured: '当前目录中尚未配置精选扩展。',
    },
    browse: {
      pageTitle: '发现扩展 · Weftale 扩展商店',
      pageDesc: '浏览并检索 Weftale 数据包、资源包、插件、Mod 与分发包。',
      heading: '发现 Weftale 扩展',
      lead: '按扩展类型、分类领域、运行宿主与标签实时组合筛选，点击任一扩展可预览权限与安装。',
      allTab: '全部',
      searchLabel: '搜索扩展',
      searchPlaceholder: '搜索扩展名称、功能或 ID（如 amber-folio）…',
      sortLabel: '排序方式',
      sortRelevance: '相关度',
      sortNameAsc: '名称 A–Z',
      sortIdAsc: '扩展 ID',
      viewListLabel: '列表视图',
      viewGridLabel: '网格视图',
      filtersHeading: '筛选条件',
      categoryGroup: '分类领域',
      kindGroup: '扩展档位',
      envGroup: '支持环境',
      tagGroup: '热门标签',
      otherOptionsGroup: '上架状态',
      includeUnlistedLabel: '显示全版本已撤架条目',
      resetFilters: '重置',
      clearAllBtn: '清除全部筛选',
      activeFiltersLabel: '当前筛选',
      shardProgressLoading: (scanned, total, matched) =>
        `正在扫描 ${scanned} / ${total} 分片 · ${matched} 项匹配`,
      shardProgressDone: (total, matched) =>
        `共 ${matched} 项扩展（已核验 ${total} 个分片）`,
      shardFallbackSsg: (count) => `共收录 ${count} 项扩展`,
      noResults: '没有找到符合当前筛选条件的扩展。可尝试调整关键词或清除部分筛选条件。',
      unlistedBadge: '已撤架',
      latestStable: '最新',
      noStableVersion: '预发行',
      viewAudit: '查看详情',
    },
    detail: {
      backToBrowse: '返回扩展目录',
      breadcrumbBrowse: '浏览目录',
      listedVersion: '正常在架',
      yankedVersion: '作者撤架',
      revokedVersion: '安全吊销',
      yankedReasonLabel: '作者撤架说明',
      revokedBannerTitle: '此版本已被安全吊销规则拦截',
      revokedRuleLabel: '规则编号',
      revokedReasonLabel: '吊销分类',
      revokedNoticeLabel: '安全通告',
      auditPlateTitle: '零信任密码学与来源审计面板',
      manifestDigestLabel: '双签 Manifest 规范摘要',
      zipDigestLabel: '归档 ZIP 内容摘要',
      zipSizeLabel: '字节大小',
      publisherLabel: '发布者身份',
      publisherKeyIdLabel: '发布者 ML-DSA-65 公钥指纹',
      dualSigLabel: '签名门禁状态',
      dualSigValue: 'Publisher + Release 双角色 ML-DSA-65 签名核验通过',
      sourceRepoLabel: '已签名源码仓库',
      sourceCommitLabel: '锁定 Git Commit',
      sourceModeLabel: '构建来源模式',
      sourcePrebuilt: '已登记源码预构建产物',
      sourceBuild: '商店可信配方构建',
      lockfileDigestLabel: 'Lockfile SHA-256',
      unitsHeading: '内含单元与静态权限声明表',
      unitDirLabel: '包内目录',
      unitTargetLabel: '目标槽位',
      unitArchiveHashLabel: '单元归档摘要 (archiveHash)',
      unitEntryLabel: '入口模块',
      unitIrLabel: '叙事 IR 版本',
      permissionsHeading: '原生权限声明（供安装前与宿主复核对比）',
      permCaps: '声明能力 (caps)',
      permOptional: '可选',
      permRequired: '必需',
      permRegisters: '扩展注册槽 (registers)',
      permHooks: '流程钩子 (writes.hooks)',
      permIntercepts: '拦截点 (writes.intercepts)',
      permIsolateProvides: '隔离提供项 (isolateProvides)',
      permInvokes: '跨模块调用 (writes.invokes)',
      permFlagNamespaces: '状态标记域 (flagNamespaces)',
      permPersistence: '持久存储级别 (persistence)',
      permNone: '无额外声明',
      depsHeading: '依赖闭包清单',
      depsEmpty: '无外部依赖。',
      depsOptional: '可选依赖',
      depsRequired: '必需依赖',
      versionsHeading: '版本时间线（按 SemVer 降序）',
      handoffTitle: '跨端安全安装交接',
      versionSelectLabel: '目标版本',
      hostOriginLabel: 'Weftale Web 宿主 Origin',
      hostOriginHint: '仅允许填写信任的 HTTPS 根域，例如 https://weftale.cbnv.me（本地存储，不外传）。',
      hostSaveBtn: '保存宿主',
      hostResetBtn: '恢复默认',
      hostSavedMsg: '自定义宿主地址已保存在当前浏览器。',
      hostErrorInvalid: '宿主地址必须是无路径、无凭据的合法 https:// Origin。',
      openInWebBtn: '在网页版 Weftale 中预览并安装',
      downloadZipBtn: '从 GitHub Release 下载 ZIP',
      downloadHintWeb: '提示：GitHub Release 下载域无浏览器跨域放行头；纯浏览器宿主可在独立信任确认页选择此本地 ZIP 核验装载，Tauri 桌面宿主支持校验白名单后直接拉取。',
      openInDesktopBtn: '在桌面端 Weftale 中打开',
      desktopOnlyNotice: '该版本仅支持桌面端（desktop）宿主，网页端一键交接已禁用。',
      revokedDisableReason: '当前选中版本命中实时吊销规则，安装与下载入口已立即锁定。',
      yankedNotice: '当前选中版本已被作者撤架（不再推荐新装，建议升级至最新在架版本）。',
      unverifiedDisableReason: '页面尚未完成实时客户端 ML-DSA-65 验签，已阻止在线一键交接；如确认使用请手工核验下方 SHA-256 与 Release 下载文件。',
      liveMismatchReason: '详情页静态元数据与实时已验签目录摘要不符或该版本已下线，已锁定全部安装与下载入口；请刷新页面重试。',
      hostUnwiredNotice: '外部交接仅发送定位意图，不含任何自动授权票据；实际闭环激活须经宿主信任界面确认（若所用宿主版本尚未接入商店入口，请先下载 ZIP 手动审核导入）。',
      challengeAwaiting: '已通过跨文档挑战将安装意图送达 Weftale 宿主，请在宿主受信界面中复核并确认本次操作。',
      challengeInstalled: 'Weftale 宿主已确认该扩展安装/激活完成。',
      challengeCancelled: '您已在 Weftale 宿主中取消本次安装。',
      challengeFailed: (code) => `Weftale 宿主返回安装中止或失败：${code}`,
      hostRangeLabel: '兼容宿主范围',
      licenseLabel: '开源/授权协议',
      categoryLabel: '分类',
      tabOverview: '概览与权限',
      tabVersions: '版本历史',
      tabAudit: '签名与溯源',
      compatibilityCardTitle: '兼容性与扩展信息',
      packageIdLabel: '扩展 ID',
      environmentsLabel: '运行环境',
      selectVersionBtn: '选择此版本',
      selectedVersionBtn: '当前版本',
      customHostSummary: '自定义 Weftale 网页宿主（高级）',
      byPublisher: (name) => `由 ${name} 发布`,
    },
    trust: {
      pageTitle: '安全透明中心 · Weftale 扩展商店',
      pageDesc: '公开查验商店 SLH-DSA 离线根链、ML-DSA 在线角色公钥、退役密钥、生效吊销列表与平台密码边界。',
      heading: '安全透明中心与根链公示',
      lead: '本页面展示由静态构建固定并经浏览器实时核验的信任根、在线角色密钥以及当前所有不可回退的安全吊销规则。',
      rootsHeading: '根签名代次与 SLH-DSA-SHA2-192s 公钥指纹',
      rootVersion: '根版本',
      rootIssuedAt: '签发时间',
      rootExpiresAt: '过期时间',
      rootThreshold: '签名阈值',
      rootFloors: '防回退最低序号下限',
      rootKeysHeading: '已登记公钥全集',
      roleKeysHeading: '在线角色分工（ML-DSA-65 · 单角色独立）',
      roleRelease: '发行复签 (release)',
      roleCatalog: '目录签名 (catalog)',
      roleRevocation: '紧急吊销 (revocation)',
      retiredKeysHeading: '已退役发行密钥',
      noRetiredKeys: '当前根周期内暂无退役发行密钥。',
      revocationsHeading: '生效中的安全吊销规则',
      revocationsEmpty: '当前安全吊销列表为空。',
      revColRuleId: '规则 ID',
      revColReason: '吊销原因',
      revColSelector: '命中选择器',
      revColNotice: '安全公告（作者/维护者原文字面）',
      revColIssuedAt: '生效时间',
      cliHeading: '本地独立验证命令行',
      cliDesc: '不信任浏览器或 CDN 时，可在本地克隆仓库使用 Node 26 零依赖 CLI 独立复核全部 209 字节测试向量与离线根链：',
      boundaryHeading: '工程密码边界与外部平台说明',
      boundaryText: '本工程严格禁用 RSA 与独立 ECC：日常使用 ML-DSA-65，离线根使用 2-of-3 SLH-DSA-SHA2-192s。GitHub Pages（Fastly）与 GitHub Releases CDN 的 TLS 握手组策略由 GitHub 平台托管控制，商店通过应用层后量子双签独立保证元数据与包内容的完整真实；若未来迁出 GitHub 托管，受控 TLS 入口强制使用 X25519MLKEM768。',
    },
    publish: {
      pageTitle: '发布指南与离线提案校验 · Weftale 扩展商店',
      pageDesc: '查看从 Weftale Author 工坊导出到 Pull Request 的免克隆发布流程，并在纯本地浏览器中核验 proposal.json 签名。',
      heading: '发布扩展与离线本地校验器',
      lead: '无需克隆仓库，直接下载单文件 weftale-shop.mjs 生成、签名并直传 PR；提交前可在下方纯本地检查签名、预算与分类（零网络上传）。',
      zeroCloneHeading: '免克隆独立 CLI（无需下载全部扩展历史）',
      zeroCloneDesc: '跳过仓库克隆与他人历史提单目录，下载单文件后量子签名工具即可在任意工作目录生成、检查并直传 GitHub Pull Request。',
      downloadCliBtn: '下载 weftale-shop.mjs',
      downloadShaBtn: '下载 .sha256 校验文件',
      cliVerifyLabel: '终端一键下载并校验 SHA-256',
      sparseCloneSummary: '维护者 / 贡献者如需克隆完整仓库源码（跳过全部提单与所有权目录）',
      stepsHeading: '免克隆三步发布流程',
      step1Title: '1. 导出与包检',
      step1Desc: '从 Author 工坊导出扩展归档 ZIP 后，本地运行独立 weftale-shop.mjs inspect-zip 核对四档结构、路径隔离与体量预算。',
      step2Title: '2. 生成签发提单',
      step2Desc: '运行 weftale-shop.mjs propose 绑定源代码仓库、完整 Commit 与开发者 ML-DSA-65 私钥，生成规范提单 JSON。',
      step3Title: '3. 免克隆直提 Pull Request',
      step3Desc: '运行 weftale-shop.mjs submit ./proposal.json 直接经 GitHub API 提交单文件并开 PR，或在下方校验后一键跳转网页建文件（首次提交须已登记 namespace 所有权）。',
      validatorHeading: '纯本地 proposal.json / 提单校验工具',
      validatorDesc: '所有检查均直接在您的浏览器内存与原生 WebCrypto 内执行，不会向任何服务器发送文件内容。',
      dropzoneHint: '将 submission.json 或 proposal.json 拖放到此处，或选择本地文件',
      chooseFileBtn: '选择 JSON 文件',
      textareaLabel: '或直接粘贴提单 JSON 正文',
      textareaPlaceholder: '{"action":"publish","proposal":{...}}',
      validateBtn: '执行本地核验',
      clearBtn: '清空输入',
      resultIdle: '等待导入或粘贴 JSON 后开始核验。',
      resultPassTitle: '本地静态结构与密码学核验通过',
      resultFailTitle: '本地核验发现阻断问题',
      checkCanonical: '规范 JCS 与预算检查',
      checkSchema: 'Registry v1 模式与语义校验',
      checkSignature: '开发者 ML-DSA-65 签名核验',
      checkPolicy: '准入分类、大小与保留命名空间策略',
      sigSkippedForYankNote: '撤架提单仅当浏览器原生支持 ML-DSA-65 时验签；若需验证密钥所有权仍须通过 CI owner 对照。',
      submitPanelTitle: '免克隆直提 Pull Request',
      submitPanelDesc: '规范 JCS 文本已就绪：点击复制标准正文贴入 GitHub 网页编辑器（切勿保留末尾多余空行），或复制下方独立 CLI 提交命令。',
      submitPanelWarnCrypto: '注意：当前浏览器不支持原生 ML-DSA-65 验签（仅完成了 JSON、结构与策略校验）。CI 会在 PR 中执行后量子验签。',
      copyCanonicalBtn: '复制规范 JCS JSON',
      openGithubNewBtn: '前往 GitHub 新建文件并开 PR',
      submitCliCmdLabel: '或使用独立 CLI 直接发起 API PR（无需 git clone）',
    },
    revocationReasons: {
      malware: '恶意代码 (malware)',
      vulnerability: '严重安全漏洞 (vulnerability)',
      'key-compromise': '密钥泄露 (key-compromise)',
      integrity: '完整性异常 (integrity)',
    },
    footer: {
      summary: 'Weftale 官方静态扩展商店 · 元数据双签保护 · 终极装载仲裁由本地可信 Weftale 宿主执行。',
      trustLink: '安全透明中心',
      publishLink: '开发者发布校验',
      browseLink: '目录检索',
    },
  },
  en: {
    brandName: 'Weftale Extension Shop',
    brandTagline: 'Official Registry · ML-DSA-65 Signed',
    skipToContent: 'Skip to main content',
    nav: {
      home: 'Home',
      browse: 'Discover',
      trust: 'Trust Center',
      publish: 'Publish',
      backToWeftale: 'Weftale App',
      menuOpen: 'Open navigation menu',
      langSwitchLabel: '切换到中文界面',
      targetLangText: '中文',
    },
    controls: {
      themeToDark: 'Switch to dark mode',
      themeToLight: 'Switch to light mode',
      modeTactile: 'Tactile',
      modeSimple: 'Simple',
      switchToSimple: 'Switch to Simple mode',
      switchToTactile: 'Switch to Tactile mode',
      copy: 'Copy',
      copied: 'Copied',
      copyFailed: 'Copy failed',
    },
    demoBanner: {
      badge: 'Demo Snapshot Preview',
      text: 'This build was generated from deterministic local fixture extensions. Live GitHub Release assets do not exist for synthetic IDs.',
    },
    trustBar: {
      checking: 'Verifying live ML-DSA-65 head & revocation list locally…',
      verified: (rootVersion, catSeq, revSeq) =>
        `Live Signature Verified · Root v${rootVersion} · Catalog #${catSeq} · Revocation #${revSeq}`,
      cryptoUnavailable: 'Native browser ML-DSA-65 unavailable; showing cached static build (direct one-click handoff locked — confirm inside Weftale host)',
      offline: (catSeq, revSeq) =>
        `Could not reach live metadata endpoint (viewing build snapshot · Catalog #${catSeq} · Revocation #${revSeq})`,
      expired: 'Live catalog or revocation metadata has expired; online install handoff is locked.',
      invalid: (code) => `Live metadata verification failed (${code}); install handoff blocked.`,
      handoffBlockedNote: 'Online handoff is locked because live client verification did not complete.',
    },
    kinds: {
      datapack: { label: 'Datapack', short: 'Datapack', description: 'Declarative narrative scripts, world lore, and chapters' },
      resourcepack: { label: 'ResourcePack', short: 'ResourcePack', description: 'UI skins, portraits, audio assets, and localization tables' },
      plugin: { label: 'Plugin', short: 'Plugin', description: 'Sandboxed codecs and scoped runtime extensions' },
      mod: { label: 'Mod', short: 'Mod', description: 'Deep same-realm script modules and Author studio extensions' },
      bundle: { label: 'Bundle', short: 'Bundle', description: 'Curated multi-unit packages shipping story, assets, and plugins' },
    },
    environments: {
      browser: 'Browser Compatible',
      desktop: 'Desktop Only / Tauri',
    },
    executionTiers: {
      data: {
        badge: 'Declarative Data',
        summary: 'Pure declarative resources or scenario IR; no arbitrary JS code execution.',
      },
      'isolated-codec': {
        badge: 'Isolated Codec',
        summary: 'Runs inside an opaque-origin iframe & dedicated Worker with host-proxied bounds.',
      },
      'trusted-realm': {
        badge: 'Trusted Realm Code',
        summary: 'Shares the host JS realm; declared permissions are advisory audit facts requiring review & explicit approval.',
      },
    },
    home: {
      pageTitle: 'Weftale Extension Shop',
      pageDesc: 'Discover and install ML-DSA-65 dual-signed datapacks, resourcepacks, plugins, mods, and bundles for Weftale.',
      heroTitle: 'Discover extensions for Weftale',
      heroLead: 'Browse scenarios, UI skins, isolated codecs, and studio mods signed by both their creators and the official registry.',
      searchPlaceholder: 'Search extensions by name, keyword, ID, or tag…',
      searchButton: 'Search',
      browseAll: 'Browse All',
      allExtensionsTab: 'All Content',
      shelfTitle: 'Featured Showcase',
      shelfViewAll: 'Browse all extensions',
      shelfEmptyTitle: 'The storefront is ready for its first releases',
      shelfEmptyDesc: 'No live extensions are published yet. Submit the first datapack, skin, or plugin, or explore the cryptographic trust center.',
      shelfEmptyBrowseCta: 'Explore Directory',
      shelfEmptyPublishCta: 'Submit an Extension',
      verifyPlateTitle: 'Registry Trust Status',
      verifyPlateRoot: 'Trusted Root',
      verifyPlateCatalog: 'Catalog Seq',
      verifyPlateRevocation: 'Revocation Seq',
      verifyPlateExpires: 'Valid Until',
      verifyPlateListedCount: 'Listed',
      verifyPlateLink: 'Trust Center',
      trustFooterToggle: 'Inspect live ML-DSA-65 digests & Head SHA-256',
      tiersHeading: 'Explore by Content Type',
      categoriesHeading: 'Browse by Category',
      envHeading: 'Compatible Runtimes',
      featuredHeading: 'Featured Extensions',
      featuredNote: 'Verified by CatalogHead index',
      noFeatured: 'No featured extensions are currently listed in this snapshot.',
    },
    browse: {
      pageTitle: 'Discover Extensions · Weftale Extension Shop',
      pageDesc: 'Discover and filter Weftale datapacks, resourcepacks, plugins, mods, and bundles.',
      heading: 'Discover extensions',
      lead: 'Filter by content type, category, runtime environment, and tags with live client-side shard verification.',
      allTab: 'All',
      searchLabel: 'Search extensions',
      searchPlaceholder: 'Search by name, keyword, or ID (e.g. amber-folio)…',
      sortLabel: 'Sort by',
      sortRelevance: 'Relevance',
      sortNameAsc: 'Name (A–Z)',
      sortIdAsc: 'Package ID',
      viewListLabel: 'List view',
      viewGridLabel: 'Grid view',
      filtersHeading: 'Filters',
      categoryGroup: 'Category',
      kindGroup: 'Content Type',
      envGroup: 'Environment',
      tagGroup: 'Tags',
      otherOptionsGroup: 'Availability',
      includeUnlistedLabel: 'Show fully yanked packages',
      resetFilters: 'Reset',
      clearAllBtn: 'Clear all filters',
      activeFiltersLabel: 'Active filters',
      shardProgressLoading: (scanned, total, matched) =>
        `Scanning ${scanned} / ${total} shards · ${matched} matches`,
      shardProgressDone: (total, matched) =>
        `${matched} extensions (${total} verified shards)`,
      shardFallbackSsg: (count) => `${count} extensions listed`,
      noResults: 'No extensions matched your current search or filters. Clear a filter or try another query.',
      unlistedBadge: 'Yanked',
      latestStable: 'Latest',
      noStableVersion: 'Pre-release',
      viewAudit: 'View details',
    },
    detail: {
      backToBrowse: 'Back to Directory',
      breadcrumbBrowse: 'Browse',
      listedVersion: 'Listed',
      yankedVersion: 'Yanked by Author',
      revokedVersion: 'Security Revoked',
      yankedReasonLabel: 'Author Yank Reason',
      revokedBannerTitle: 'This version is blocked by an active revocation rule',
      revokedRuleLabel: 'Rule ID',
      revokedReasonLabel: 'Category',
      revokedNoticeLabel: 'Security Notice',
      auditPlateTitle: 'Zero-Trust Cryptographic & Provenance Audit',
      manifestDigestLabel: 'Signed Manifest Canonical SHA-256',
      zipDigestLabel: 'Archive ZIP SHA-256',
      zipSizeLabel: 'Archive Bytes',
      publisherLabel: 'Publisher Name',
      publisherKeyIdLabel: 'Publisher ML-DSA-65 Key Fingerprint',
      dualSigLabel: 'Signature Verification',
      dualSigValue: 'Publisher + Release Dual ML-DSA-65 Verified',
      sourceRepoLabel: 'Signed Source Repository',
      sourceCommitLabel: 'Pinned Git Commit',
      sourceModeLabel: 'Build Provenance Mode',
      sourcePrebuilt: 'Signed source-pinned prebuilt artifact',
      sourceBuild: 'Reproducible registry recipe build',
      lockfileDigestLabel: 'Lockfile SHA-256',
      unitsHeading: 'Packaged Units & Static Permission Matrix',
      unitDirLabel: 'Archive Subdirectory',
      unitTargetLabel: 'Targets',
      unitArchiveHashLabel: 'Unit Archive Digest (archiveHash)',
      unitEntryLabel: 'Entry Module',
      unitIrLabel: 'Narrative IR',
      permissionsHeading: 'Declared Permissions (Re-audited by Host Before Load)',
      permCaps: 'Capabilities (caps)',
      permOptional: 'optional',
      permRequired: 'required',
      permRegisters: 'Registrations (registers)',
      permHooks: 'Lifecycle Hooks (writes.hooks)',
      permIntercepts: 'Intercepts (writes.intercepts)',
      permIsolateProvides: 'Isolate Provides (isolateProvides)',
      permInvokes: 'Invokes (writes.invokes)',
      permFlagNamespaces: 'Flag Namespaces',
      permPersistence: 'Persistence Scope',
      permNone: 'None declared',
      depsHeading: 'Dependency Closure',
      depsEmpty: 'No external dependencies.',
      depsOptional: 'Optional',
      depsRequired: 'Required',
      versionsHeading: 'Version Timeline (SemVer Descending)',
      handoffTitle: 'Cross-Origin Install Handoff',
      versionSelectLabel: 'Target Version',
      hostOriginLabel: 'Weftale Web Host Origin',
      hostOriginHint: 'Must be a trusted https:// origin without path or credentials (stored locally in your browser only).',
      hostSaveBtn: 'Save Host',
      hostResetBtn: 'Default',
      hostSavedMsg: 'Custom host origin saved in local storage.',
      hostErrorInvalid: 'Host origin must be a valid https:// origin with root path only.',
      openInWebBtn: 'Preview & Install in Weftale Web',
      downloadZipBtn: 'Download ZIP from GitHub Release',
      downloadHintWeb: 'Note: GitHub Release asset domains redirect without CORS headers. Pure-browser hosts accept this downloaded ZIP in the trusted confirmation page for exact SHA-256 verification; Tauri Desktop downloads natively via domain allowlist.',
      openInDesktopBtn: 'Open in Weftale Desktop',
      desktopOnlyNotice: 'This version targets desktop only. Browser one-click handoff is disabled.',
      revokedDisableReason: 'The selected version matches an active security revocation rule; install and download actions are locked.',
      yankedNotice: 'The selected version has been yanked by its author and is not recommended for new installs.',
      unverifiedDisableReason: 'Live client ML-DSA-65 verification did not complete; online one-click handoff is disabled. Inspect checksums manually before offline import.',
      liveMismatchReason: 'Static detail metadata does not match the live verified catalog digest (or this version is no longer listed); install and download actions are locked. Refresh the page and retry.',
      hostUnwiredNotice: 'Cross-origin navigation transmits target coordinates only (zero pre-authorization). Activation always requires confirmation in your trusted Weftale host.',
      challengeAwaiting: 'Install intent submitted via host challenge; review and confirm inside your Weftale host.',
      challengeInstalled: 'Weftale host reported installation completed.',
      challengeCancelled: 'Installation was cancelled inside your Weftale host.',
      challengeFailed: (code) => `Weftale host rejected or failed installation: ${code}`,
      hostRangeLabel: 'Host Compatibility',
      licenseLabel: 'License',
      categoryLabel: 'Category',
      tabOverview: 'Overview',
      tabVersions: 'Versions',
      tabAudit: 'Security & Audit',
      compatibilityCardTitle: 'Compatibility & Details',
      packageIdLabel: 'Package ID',
      environmentsLabel: 'Environments',
      selectVersionBtn: 'Select version',
      selectedVersionBtn: 'Selected',
      customHostSummary: 'Custom Web Host Origin (Advanced)',
      byPublisher: (name) => `by ${name}`,
    },
    trust: {
      pageTitle: 'Trust & Transparency · Weftale Extension Shop',
      pageDesc: 'Inspect offline SLH-DSA-SHA2-192s roots, online ML-DSA-65 role keys, retired release keys, active revocations, and platform crypto boundaries.',
      heading: 'Trust Root & Cryptographic Transparency',
      lead: 'Review every signed root generation, separated online ML-DSA-65 role key, and monotonic security revocation rule verified by this browser.',
      rootsHeading: 'Signed Root Generations (2-of-3 SLH-DSA-SHA2-192s)',
      rootVersion: 'Root Version',
      rootIssuedAt: 'Issued At',
      rootExpiresAt: 'Expires At',
      rootThreshold: 'Root Threshold',
      rootFloors: 'Anti-Rollback Sequence Floors',
      rootKeysHeading: 'Registered Public Keys',
      roleKeysHeading: 'Separated Online Roles (ML-DSA-65)',
      roleRelease: 'Release Signing (release)',
      roleCatalog: 'Catalog Head Signing (catalog)',
      roleRevocation: 'Fast Revocation Signing (revocation)',
      retiredKeysHeading: 'Retired Release Keys',
      noRetiredKeys: 'No retired release keys in the current root.',
      revocationsHeading: 'Active Security Revocations',
      revocationsEmpty: 'There are currently zero active revocation rules.',
      revColRuleId: 'Rule ID',
      revColReason: 'Reason',
      revColSelector: 'Selector',
      revColNotice: 'Security Notice (Verbatim)',
      revColIssuedAt: 'Issued At',
      cliHeading: 'Independent Offline CLI Verification',
      cliDesc: 'You can independently verify the 209-byte canonical vector and root rotation chain locally with zero third-party runtime dependencies on Node 26:',
      boundaryHeading: 'Cryptographic Engineering & Hosting Boundary',
      boundaryText: 'RSA and standalone ECC are strictly prohibited across this project. Daily roles use ML-DSA-65 and offline roots use 2-of-3 SLH-DSA-SHA2-192s. Because GitHub Pages (Fastly) and Releases CDN control TLS key exchange groups at the platform layer, content authenticity and anti-rollback rely unconditionally on application-layer post-quantum signatures; self-hosted TLS ingress endpoints require X25519MLKEM768.',
    },
    publish: {
      pageTitle: 'Publish & Offline Validator · Weftale Extension Shop',
      pageDesc: 'Export your extension from Weftale Author, sign a proposal with the zero-clone standalone CLI, and open a PR without cloning.',
      heading: 'Publish Guide & Offline Proposal Validator',
      lead: 'Download the standalone weftale-shop.mjs tool to inspect, sign, and submit a PR without cloning repo history, or validate locally below.',
      zeroCloneHeading: 'Zero-Clone Standalone CLI (Skip Extension History)',
      zeroCloneDesc: 'Avoid cloning historical submissions. Download the standalone post-quantum CLI to prepare, sign, and open a submission PR from any directory.',
      downloadCliBtn: 'Download weftale-shop.mjs',
      downloadShaBtn: 'Download .sha256 Checksum',
      cliVerifyLabel: 'Download & verify SHA-256 in terminal',
      sparseCloneSummary: 'For maintainers & contributors needing repo source (skipping submissions & owners)',
      stepsHeading: 'Three-Step Zero-Clone Workflow',
      step1Title: '1. Inspect Archive Locally',
      step1Desc: 'Export your ZIP from Weftale Author and run standalone weftale-shop.mjs inspect-zip to check 4-tier layout and budget limits.',
      step2Title: '2. Sign Proposal JSON',
      step2Desc: 'Run weftale-shop.mjs propose to bind repository, full Git commit, and publisher ML-DSA-65 signature into a canonical submission.',
      step3Title: '3. Submit Pull Request (Zero Clone)',
      step3Desc: 'Run weftale-shop.mjs submit ./proposal.json to open a single-file PR via GitHub API, or validate below and jump directly to GitHub Web New File.',
      validatorHeading: '100% Local Proposal & Submission Validator',
      validatorDesc: 'All validation executes inside your browser using native WebCrypto and src/protocol/index.mjs — zero files leave your machine.',
      dropzoneHint: 'Drop a submission.json or proposal.json file here, or pick a local file',
      chooseFileBtn: 'Select JSON File',
      textareaLabel: 'Or paste submission / proposal JSON directly',
      textareaPlaceholder: '{"action":"publish","proposal":{...}}',
      validateBtn: 'Validate Locally',
      clearBtn: 'Clear',
      resultIdle: 'Drop a file or paste JSON above to run local checks.',
      resultPassTitle: 'Local Schema, Budget & Signature Checks Passed',
      resultFailTitle: 'Validation Blocked by Errors',
      checkCanonical: 'Canonical JCS & Byte Budget',
      checkSchema: 'Registry v1 Document Validation',
      checkSignature: 'Publisher ML-DSA-65 Signature',
      checkPolicy: 'Admission Category, Sizes & Reserved Namespace Policy',
      sigSkippedForYankNote: 'Publisher signature is checked if WebCrypto ML-DSA-65 is supported; CI still verifies namespace owner key binding.',
      submitPanelTitle: 'Zero-Clone Pull Request Submission',
      submitPanelDesc: 'Canonical JCS JSON is ready. Copy it into GitHub Web Editor (do not leave an extra trailing newline), or run the standalone CLI command below.',
      submitPanelWarnCrypto: 'Note: Native WebCrypto ML-DSA-65 is unavailable in this browser (JSON, schema, and policy passed). CI will verify signatures on PR.',
      copyCanonicalBtn: 'Copy Canonical JCS JSON',
      openGithubNewBtn: 'Create File & Open PR on GitHub',
      submitCliCmdLabel: 'Or open a PR directly via standalone CLI (zero git clone)',
    },
    revocationReasons: {
      malware: 'Malware',
      vulnerability: 'Critical Vulnerability',
      'key-compromise': 'Key Compromise',
      integrity: 'Integrity Failure',
    },
    footer: {
      summary: 'Weftale Official Static Extension Shop · Dual-Signed Metadata · Final Verification & Trust Decisions Execute in Your Weftale Host.',
      trustLink: 'Trust & Transparency',
      publishLink: 'Publish & Validate',
      browseLink: 'Browse Catalog',
    },
  },
};
