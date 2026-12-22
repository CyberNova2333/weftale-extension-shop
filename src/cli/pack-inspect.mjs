/**
 * Weftale 扩展 ZIP 解包取证器（与 weftale manifest.ts / inspect.ts / rules.ts 同口径）。
 * 负责核对 pack.json、signature.json、逐文件哈希、archiveHash、四档权限投影与代码静态扫描。
 */
import { fail } from '../protocol/errors.mjs';
import { canonicalize, parseStrictJSON } from '../protocol/json.mjs';
import { parseVersion } from '../protocol/semver.mjs';
import { sha256Digest, verifyPackSignature } from './crypto.mjs';
import { DEFAULT_ZIP_LIMITS, isSafeRelativePath, isSecureUiPath, readAllZipFiles } from './zip.mjs';

const ID_PATTERN = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*\.)+[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const CAP_PATTERN = /^caps:[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const IMPL_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const OP_PATTERN = /^[a-z0-9][a-z0-9_.-]{0,63}:[a-z][a-z0-9-]{0,63}$/;
const FLAG_NS_PATTERN = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const CODEC_SLOT = 'translate:codec@1';
const PRESENTATION_SLOT = 'script:presentation@1';
const CONTENT_ROOTS = ['data/', 'assets/', 'code/'];
const UNIT_KINDS = ['datapack', 'resourcepack', 'plugin', 'mod'];
const PACKAGE_KINDS = [...UNIT_KINDS, 'bundle'];
const RESERVED_FLAG_NAMESPACES = new Set(['core', 'sui']);

const BROWSER_MAX_ZIP_BYTES = 64 * 1024 * 1024;
const DESKTOP_MAX_ZIP_BYTES = 256 * 1024 * 1024;

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertValidId(value, label) {
  if (typeof value !== 'string' || value.length < 3 || value.length > 128 || !ID_PATTERN.test(value)) {
    fail('PACK_INVALID', `${label} 不是合法的稳定商店 ID`);
  }
}

function assertUniqueStrings(value, label, min = 0) {
  if (!Array.isArray(value) || value.length < min) fail('PACK_INVALID', `${label} 须为满足长度要求的数组`);
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string' || !item.length || seen.has(item)) {
      fail('PACK_INVALID', `${label} 存在空值或重复项`);
    }
    seen.add(item);
  }
  return value;
}

const FORBIDDEN_DISPLAY_CHARS = /[\p{Cc}\p{Cf}\p{Cn}\p{Co}\p{Zl}\p{Zp}]/u;

function assertSafeDisplayText(value, label) {
  if (typeof value !== 'string' || !value) fail('PACK_INVALID', `${label} 缺失`);
  const normalized = value.normalize('NFC');
  if (normalized !== normalized.trim() || FORBIDDEN_DISPLAY_CHARS.test(normalized)) {
    fail('PACK_POLICY_REJECTED', `${label} 包含非法首尾空白、Bidi、零宽或控制字符`);
  }
}

function scanCodeSource(entryPath, sourceText, environments) {
  const findings = [];
  if (/(?:from\s+|import\s*\(\s*)['"`](?:https?:|data:|blob:)/i.test(sourceText)) {
    fail('PACK_POLICY_REJECTED', `代码入口 ${entryPath} 存在远程或内联 URL import，商店禁止加载未固定代码`);
  }
  if (environments.includes('browser') &&
      /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"`](?:node:|@tauri-apps\/)/.test(sourceText)) {
    fail('PACK_COMPAT_REJECTED', `声明支持 browser 的代码入口 ${entryPath} 引用了 node: 或 @tauri-apps/ 模块`);
  }
  if (/\bimport\s*\(\s*(?!['"`])/.test(sourceText)) {
    findings.push({ level: 'review', code: 'DYNAMIC_IMPORT_SYNTAX', path: entryPath, message: '检测到非常量动态 import()，须人工代码审核' });
  }
  if (/\beval\s*\(|new\s+Function\b|\(\s*0\s*,\s*eval\s*\)|\bconstructor\s*(?:\.\s*constructor|\[\s*['"`]constructor['"`]\s*\])|\[['"`]eval['"`]\]/.test(sourceText)) {
    findings.push({ level: 'review', code: 'DYNAMIC_CODE_SYNTAX', path: entryPath, message: '检测到直接或间接动态代码执行语法，须人工代码审核' });
  }
  return findings;
}

function inspectSingleUnit(unitFiles, dir, expectedOuter, options) {
  const prefix = dir === '.' ? '' : `${dir}/`;
  const packBytes = unitFiles.get('pack.json');
  if (!packBytes) fail('PACK_INVALID', `单元 (${dir}) 缺少 pack.json`);

  let pack;
  try {
    pack = parseStrictJSON(packBytes, { maxBytes: 8 * 1024 * 1024 });
  } catch (err) {
    fail('PACK_INVALID', `单元 (${dir}) pack.json 非合法严格 UTF-8 JSON: ${err.message}`);
  }
  if (!isPlainObject(pack)) fail('PACK_INVALID', `单元 (${dir}) pack.json 必须是对象`);
  if (pack.format !== 1) fail('PACK_INVALID', `单元 (${dir}) 仅支持 format=1`);

  assertValidId(pack.id, `单元 (${dir}).id`);
  if (typeof pack.version !== 'string') fail('PACK_INVALID', `单元 (${dir}) 缺少 version`);
  parseVersion(pack.version);
  assertSafeDisplayText(pack.name, `单元 (${dir}).name`);
  assertSafeDisplayText(pack.publisher, `单元 (${dir}).publisher`);
  if (!UNIT_KINDS.includes(pack.kind)) fail('PACK_INVALID', `单元 (${dir}) kind 不合法: ${pack.kind}`);

  if (expectedOuter) {
    if (pack.id !== expectedOuter.id || pack.version !== expectedOuter.version || pack.kind !== expectedOuter.kind) {
      fail('PACK_INVALID', '独立单元的 id/version/kind 与外层描述不一致');
    }
  }

  const allPaths = [...unitFiles.keys()].sort();
  const contentPaths = [];
  let hasSignature = false;
  for (const rel of allPaths) {
    if (isSecureUiPath(rel)) {
      fail('PACK_POLICY_REJECTED', `严禁触碰安全关键界面路径：${prefix}${rel}`);
    }
    if (rel === 'pack.json') continue;
    if (rel === 'signature.json') { hasSignature = true; continue; }
    if (!CONTENT_ROOTS.some(r => rel.startsWith(r))) {
      fail('PACK_INVALID', `单元 (${dir}) 包含非法顶层路径：${rel}`);
    }
    contentPaths.push(rel);
  }

  if (!isPlainObject(pack.files)) fail('PACK_INVALID', `单元 (${dir}) 缺少 files 映射`);
  const declaredEntries = Object.entries(pack.files);
  if (declaredEntries.length !== contentPaths.length) {
    fail('PACK_INVALID', `单元 (${dir}) files 映射数量与实际内容文件不符`);
  }
  for (const [rel, expectedHash] of declaredEntries) {
    if (!isSafeRelativePath(rel) || !CONTENT_ROOTS.some(r => rel.startsWith(r))) {
      fail('PACK_INVALID', `单元 (${dir}) files 含非法路径：${rel}`);
    }
    if (typeof expectedHash !== 'string' || !DIGEST_PATTERN.test(expectedHash)) {
      fail('PACK_INVALID', `单元 (${dir}) files 哈希格式非法：${rel}`);
    }
    const actualBytes = unitFiles.get(rel);
    if (!actualBytes) fail('PACK_INVALID', `单元 (${dir}) 声明的文件缺失：${rel}`);
    if (sha256Digest(actualBytes) !== expectedHash) {
      fail('PACK_INVALID', `单元 (${dir}) 文件内容哈希与 pack.json 不符：${rel}`);
    }
  }

  const targets = assertUniqueStrings(pack.targets ?? [], `单元 (${dir}).targets`);
  if (!Array.isArray(pack.caps)) fail('PACK_INVALID', `单元 (${dir}) 缺少 caps 数组`);
  const capSeen = new Set();
  const caps = pack.caps.map(item => {
    if (!isPlainObject(item) || typeof item.name !== 'string' || !CAP_PATTERN.test(item.name)) {
      fail('PACK_INVALID', `单元 (${dir}) caps 项不合法`);
    }
    if (item.optional !== undefined && typeof item.optional !== 'boolean') {
      fail('PACK_INVALID', `单元 (${dir}) caps.optional 须为布尔值`);
    }
    if (capSeen.has(item.name)) fail('PACK_INVALID', `单元 (${dir}) caps 重复: ${item.name}`);
    capSeen.add(item.name);
    return { name: item.name, optional: item.optional === true };
  });

  if (!Array.isArray(pack.registers)) fail('PACK_INVALID', `单元 (${dir}) 缺少 registers 数组`);
  const regSeen = new Set();
  const registers = pack.registers.map(item => {
    if (!isPlainObject(item) || typeof item.slot !== 'string' || typeof item.name !== 'string') {
      fail('PACK_INVALID', `单元 (${dir}) registers 项不合法`);
    }
    const pattern = item.slot === PRESENTATION_SLOT ? OP_PATTERN : IMPL_PATTERN;
    if (!pattern.test(item.name)) fail('PACK_INVALID', `单元 (${dir}) registers.name 不合法: ${item.name}`);
    const rk = `${item.slot}\0${item.name}`;
    if (regSeen.has(rk)) fail('PACK_INVALID', `单元 (${dir}) registers 重复登记`);
    regSeen.add(rk);
    if (item.slot === CODEC_SLOT) {
      const formats = assertUniqueStrings(item.formats, `单元 (${dir}).registers.formats`, 1);
      return { slot: item.slot, name: item.name, formats: [...formats] };
    }
    if (item.formats !== undefined) {
      fail('PACK_INVALID', `单元 (${dir}) 只有 ${CODEC_SLOT} 可以声明 formats`);
    }
    return { slot: item.slot, name: item.name };
  });

  let writes = { hooks: [], intercepts: [], isolateProvides: [], invokes: [] };
  if (pack.writes !== undefined) {
    if (!isPlainObject(pack.writes)) fail('PACK_INVALID', `单元 (${dir}) writes 须为对象`);
    const rawHooks = pack.writes.hooks ?? [];
    if (!Array.isArray(rawHooks)) fail('PACK_INVALID', `单元 (${dir}) writes.hooks 须为数组`);
    const hookSeen = new Set();
    const hooks = rawHooks.map(h => {
      if (!isPlainObject(h) || typeof h.slot !== 'string' || !h.slot || !['before', 'after', 'replace'].includes(h.phase)) {
        fail('PACK_INVALID', `单元 (${dir}) writes.hooks 项不合法`);
      }
      const hk = `${h.slot}\0${h.phase}`;
      if (hookSeen.has(hk)) fail('PACK_INVALID', `单元 (${dir}) writes.hooks 重复`);
      hookSeen.add(hk);
      return { slot: h.slot, phase: h.phase };
    });
    const intercepts = [...assertUniqueStrings(pack.writes.intercepts ?? [], `单元 (${dir}).writes.intercepts`)];
    const isolateProvides = [...assertUniqueStrings(pack.writes.isolateProvides ?? [], `单元 (${dir}).writes.isolateProvides`)];
    const invokes = [...assertUniqueStrings(pack.writes.invokes ?? [], `单元 (${dir}).writes.invokes`)];
    writes = { hooks, intercepts, isolateProvides, invokes };
  }

  const flagNamespaces = [...assertUniqueStrings(pack.flagNamespaces ?? [], `单元 (${dir}).flagNamespaces`)];
  for (const ns of flagNamespaces) {
    if (!FLAG_NS_PATTERN.test(ns)) fail('PACK_INVALID', `单元 (${dir}) flagNamespaces 格式不合法: ${ns}`);
    if (RESERVED_FLAG_NAMESPACES.has(ns)) fail('PACK_POLICY_REJECTED', `单元 (${dir}) 禁止声明保留命名空间: ${ns}`);
  }

  let persistence = null;
  if (pack.persistence !== undefined) {
    if (!['none', 'closed', 'public'].includes(pack.persistence)) {
      fail('PACK_INVALID', `单元 (${dir}) persistence 不合法`);
    }
    persistence = pack.persistence;
  }

  const isData = pack.kind === 'datapack' || pack.kind === 'resourcepack';
  let signatureInfo = { state: 'unsigned' };
  if (hasSignature) {
    let sigObj;
    try {
      sigObj = parseStrictJSON(unitFiles.get('signature.json'), { maxBytes: 128 * 1024 });
    } catch {
      fail('PACK_SIGNATURE_INVALID', `单元 (${dir}) signature.json 不是合法 JSON`);
    }
    const verified = verifyPackSignature(sigObj, pack);
    if (!verified.ok) {
      fail('PACK_SIGNATURE_INVALID', `单元 (${dir}) 签名无效: ${verified.reason}`);
    }
    if (options.expectedPublisherKeyId && verified.fingerprint !== options.expectedPublisherKeyId) {
      fail('PACK_SIGNATURE_INVALID', `单元 (${dir}) 包内签名指纹 (${verified.fingerprint}) 与提单发布者不符`);
    }
    signatureInfo = { state: 'valid', alg: verified.alg, fingerprint: verified.fingerprint };
  }

  const codeFindings = [];
  let execution;
  const unitSpecific = {};

  if (isData) {
    if (typeof pack.ir !== 'string' || !pack.ir) fail('PACK_INVALID', `数据单元 (${dir}) 缺少 ir`);
    if (pack.entry !== undefined) fail('PACK_INVALID', `数据单元 (${dir}) 不得声明 entry`);
    if (contentPaths.some(p => p.startsWith('code/'))) fail('PACK_INVALID', `数据单元 (${dir}) 不得包含 code/ 文件`);
    if (pack.kind === 'datapack' && contentPaths.some(p => p.startsWith('assets/'))) {
      fail('PACK_INVALID', `数据包 (${dir}) 不得包含 assets/ 文件`);
    }
    if (caps.length > 0 || registers.length > 0 ||
        writes.hooks.length > 0 || writes.intercepts.length > 0 ||
        writes.isolateProvides.length > 0 || writes.invokes.length > 0) {
      fail('PACK_INVALID', `数据单元 (${dir}) 不得声明能力、登记位、代码写边或 invokes`);
    }
    execution = 'data';
    unitSpecific.ir = pack.ir;
  } else {
    if (!hasSignature) {
      fail('PACK_SIGNATURE_INVALID', `代码单元 (${dir}) 必须附带有效的后量子 signature.json`);
    }
    if (typeof pack.entry !== 'string' || !isSafeRelativePath(pack.entry) || !pack.entry.startsWith('code/')) {
      fail('PACK_INVALID', `代码单元 (${dir}) 须声明 code/ 下的单个入口`);
    }
    const codeFiles = contentPaths.filter(p => p.startsWith('code/'));
    if (codeFiles.length !== 1 || codeFiles[0] !== pack.entry) {
      fail('PACK_INVALID', `代码单元 (${dir}) code/ 下有且仅允许存在入口文件 ${pack.entry}`);
    }
    if (!isPlainObject(pack.budget)) fail('PACK_INVALID', `代码单元 (${dir}) 必须声明 budget`);
    if (persistence === null) fail('PACK_INVALID', `代码单元 (${dir}) 必须声明 persistence`);

    const hasWriteEdges = writes.hooks.length > 0 || writes.intercepts.length > 0 || writes.isolateProvides.length > 0;
    const expectedKind = hasWriteEdges ? 'mod' : 'plugin';
    if (pack.kind !== expectedKind) {
      fail('PACK_INVALID', `代码单元 (${dir}) kind=${pack.kind} 与实际写边推导 (${expectedKind}) 不一致`);
    }
    const hasCodec = registers.some(r => r.slot === CODEC_SLOT);
    if (hasCodec) {
      if (pack.kind !== 'plugin') fail('PACK_INVALID', `Mod 单元 (${dir}) 不得登记 ${CODEC_SLOT}`);
      if (!registers.every(r => r.slot === CODEC_SLOT)) {
        fail('PACK_INVALID', `隔离 codec 单元 (${dir}) 不得声明其它登记位`);
      }
      execution = 'isolated-codec';
    } else {
      execution = 'trusted-realm';
    }
    unitSpecific.entry = pack.entry;
    let entryText;
    try {
      entryText = utf8Decoder.decode(unitFiles.get(pack.entry));
    } catch {
      fail('PACK_INVALID', `代码入口 (${pack.entry}) 不是合法 UTF-8 文本`);
    }
    codeFindings.push(...scanCodeSource(`${prefix}${pack.entry}`, entryText, options.environments));
  }

  // 与 weftale inspect.ts line 127 同口径：全文件（含 pack.json 与存在的 signature.json）路径 → sha256 表做 JCS 再哈希
  const fileHashMap = {};
  for (const rel of allPaths) {
    fileHashMap[rel] = sha256Digest(unitFiles.get(rel));
  }
  const archiveHash = sha256Digest(Buffer.from(canonicalize(fileHashMap), 'utf8'));

  return {
    unit: {
      dir,
      id: pack.id,
      version: pack.version,
      kind: pack.kind,
      execution,
      ...unitSpecific,
      targets: [...targets],
      archiveHash,
      permissions: { caps, registers, writes, flagNamespaces, persistence },
    },
    pack,
    signatureInfo,
    codeFindings,
  };
}

export function inspectWeftaleZip(zipInput, options = {}) {
  const environments = options.environments ?? ['browser'];
  if (!Array.isArray(environments) || environments.length === 0 ||
      !environments.every(e => e === 'browser' || e === 'desktop')) {
    fail('INVALID_INPUT', 'environments 只能包含 browser 或 desktop');
  }
  const maxZipBytes = environments.includes('browser') ? BROWSER_MAX_ZIP_BYTES : DESKTOP_MAX_ZIP_BYTES;
  const customLimits = options.limits
    ? { ...options.limits, archiveBytes: Math.min(options.limits.archiveBytes ?? maxZipBytes, maxZipBytes) }
    : { ...DEFAULT_ZIP_LIMITS, archiveBytes: maxZipBytes };

  const { zipBytes, entries, files, extractedBytes } = readAllZipFiles(zipInput, customLimits);
  const zipSha256 = sha256Digest(zipBytes);

  const rootPackBytes = files.get('pack.json');
  if (!rootPackBytes) fail('PACK_INVALID', 'ZIP 根目录缺少 pack.json');
  let rootPack;
  try {
    rootPack = parseStrictJSON(rootPackBytes, { maxBytes: 8 * 1024 * 1024 });
  } catch (err) {
    fail('PACK_INVALID', `根目录 pack.json 解析失败: ${err.message}`);
  }
  if (!isPlainObject(rootPack) || rootPack.format !== 1) fail('PACK_INVALID', '根目录 pack.json 格式无效');
  assertValidId(rootPack.id, 'pack.id');
  if (typeof rootPack.version !== 'string') fail('PACK_INVALID', 'pack.version 缺失');
  parseVersion(rootPack.version);
  if (typeof rootPack.name !== 'string' || !rootPack.name) fail('PACK_INVALID', 'pack.name 缺失');
  if (typeof rootPack.publisher !== 'string' || !rootPack.publisher) fail('PACK_INVALID', 'pack.publisher 缺失');
  if (!PACKAGE_KINDS.includes(rootPack.kind)) fail('PACK_INVALID', `不支持的包类型：${rootPack.kind}`);

  if (rootPack.kind !== 'bundle') {
    const res = inspectSingleUnit(files, '.', {
      id: rootPack.id,
      version: rootPack.version,
      kind: rootPack.kind,
    }, { ...options, environments });
    return {
      zipSha256,
      zipBytes: zipBytes.length,
      extractedBytes,
      fileCount: entries.length,
      packageId: rootPack.id,
      packageVersion: rootPack.version,
      packageKind: rootPack.kind,
      packageName: rootPack.name,
      packagePublisher: rootPack.publisher,
      units: [res.unit],
      unitSignatures: [res.signatureInfo],
      codeFindings: res.codeFindings,
    };
  }

  // 分发包 bundle：严格检查各子目录互不嵌套且包外无杂项文件
  if (!Array.isArray(rootPack.units) || rootPack.units.length === 0) {
    fail('PACK_INVALID', 'bundle 包必须列出非空 units 目录列表');
  }
  const unitDirs = [];
  const seenDir = new Set();
  for (const dir of rootPack.units) {
    if (typeof dir !== 'string' || dir === '.' || !isSafeRelativePath(dir)) {
      fail('PACK_INVALID', `bundle 子单元路径不合法：${dir}`);
    }
    const cleanDir = dir.replace(/\/+$/, '');
    if (seenDir.has(cleanDir)) fail('PACK_INVALID', `bundle 存在重复子单元目录：${cleanDir}`);
    seenDir.add(cleanDir);
    unitDirs.push(cleanDir);
  }
  const nulSorted = unitDirs.map(d => d.replaceAll('/', '\0')).sort();
  for (let i = 1; i < nulSorted.length; i++) {
    if (nulSorted[i].startsWith(nulSorted[i - 1] + '\0')) {
      fail('PACK_INVALID', 'bundle 子单元目录不得相互包含');
    }
  }

  const allowedPrefixes = unitDirs.map(d => d + '/');
  for (const path of files.keys()) {
    if (path === 'pack.json') continue;
    if (!allowedPrefixes.some(p => path.startsWith(p))) {
      fail('PACK_INVALID', `bundle 根目录存在未归属子单元的文件：${path}`);
    }
  }

  const units = [];
  const unitSignatures = [];
  const codeFindings = [];
  const unitIdSeen = new Set();
  const pkgNs = rootPack.id.split('.')[0];
  let codePublisherFingerprint = options.expectedPublisherKeyId;

  for (const dir of unitDirs) {
    const prefix = dir + '/';
    const subFiles = new Map();
    for (const [path, bytes] of files.entries()) {
      if (path.startsWith(prefix)) subFiles.set(path.slice(prefix.length), bytes);
    }
    const res = inspectSingleUnit(subFiles, dir, null, {
      ...options,
      environments,
      expectedPublisherKeyId: codePublisherFingerprint,
    });
    if (res.unit.id.split('.')[0] !== pkgNs) {
      fail('PACK_INVALID', `bundle 子单元 ${res.unit.id} 必须与外层包 ${rootPack.id} 同属命名空间 ${pkgNs}`);
    }
    if (unitIdSeen.has(res.unit.id)) fail('PACK_INVALID', `bundle 存在重复单元 ID：${res.unit.id}`);
    unitIdSeen.add(res.unit.id);
    if (res.signatureInfo.state === 'valid') {
      if (!codePublisherFingerprint) codePublisherFingerprint = res.signatureInfo.fingerprint;
      else if (codePublisherFingerprint !== res.signatureInfo.fingerprint) {
        fail('PACK_SIGNATURE_INVALID', 'bundle 内存在不同发布者密钥签署的子单元');
      }
    }
    units.push(res.unit);
    unitSignatures.push(res.signatureInfo);
    codeFindings.push(...res.codeFindings);
  }

  return {
    zipSha256,
    zipBytes: zipBytes.length,
    extractedBytes,
    fileCount: entries.length,
    packageId: rootPack.id,
    packageVersion: rootPack.version,
    packageKind: 'bundle',
    packageName: rootPack.name,
    packagePublisher: rootPack.publisher,
    units,
    unitSignatures,
    codeFindings,
  };
}
