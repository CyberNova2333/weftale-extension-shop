#!/usr/bin/env node
/** 本地、有预算的检查入口。不联网，不导入外来代码，不写入信任状态。 */
import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import {
  RegistryError, JSON_LIMITS, parseStrictJSON, validateDocument, DOCUMENT_KINDS,
  sha256, verifyReference, verifyProposal, verifyManifest, verifyRoot,
  acceptCatalogHead, acceptRevocationList,
} from '../src/protocol/index.mjs';

const HELP = [
  '用法：node scripts/registry-check.mjs <file.json> [选项]',
  '',
  '默认只检查严格规范 JSON 与协议结构；输出不代表签名可信或可安装。',
  '--kind <kind>                   显式指定对象类型（否则按正文推断）',
  '--verify                        验证 proposal/manifest/root/在线元数据签名',
  '--trusted-root <file.json>       已通过独立渠道信任的根锚',
  '--trusted-root-sha256 <digest>   根锚完整规范字节的 sha256:<64小写hex>',
  '--previous <file.json>           调用方已接受的同类在线元数据',
  '--retired-approvals <file.json>   历史发行批准表（manifest，可重复）',
  '--now <YYYY-MM-DDTHH:mm:ssZ>      显式测试时钟；默认本机当前时间',
  '--help                          显示此说明',
  '',
  '核心不下载兼容验签器。原生算法不可用时明确失败。',
  '根文件与指纹必须来自可信配置；现场计算陌生根的指纹不能建立信任。',
  '可用类型：' + DOCUMENT_KINDS.join(', '),
].join('\n');

function invalid(message) {
  throw new RegistryError('CLI_USAGE', message);
}
function optionsFor(args) {
  const options = { retiredApprovals: [] };
  const valued = new Map([
    ['--kind', 'kind'], ['--trusted-root', 'trustedRoot'],
    ['--trusted-root-sha256', 'trustedRootSha256'], ['--previous', 'previous'],
    ['--now', 'now'], ['--retired-approvals', 'retiredApprovals'],
  ]);
  const seen = new Set();
  let positional = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!positional && arg === '--') { positional = true; continue; }
    if (!positional && arg === '--verify') {
      if (seen.has(arg)) invalid('选项不能重复');
      seen.add(arg);
      options.verify = true;
    } else if (!positional && valued.has(arg)) {
      if (seen.has(arg) && arg !== '--retired-approvals') invalid('选项不能重复');
      seen.add(arg);
      const value = args[++i];
      if (!value || value.startsWith('--')) invalid('选项缺少值');
      const key = valued.get(arg);
      if (key === 'retiredApprovals') {
        if (options.retiredApprovals.length >= 128) invalid('历史批准表数量超过预算');
        options.retiredApprovals.push(value);
      } else options[key] = value;
    } else {
      if (!positional && arg.startsWith('-')) invalid('未知选项');
      if (options.file !== undefined) invalid('只能指定一个待检查文件');
      options.file = arg;
    }
  }
  if (!options.file) invalid('必须指定待检查文件');
  if (options.kind !== undefined && !DOCUMENT_KINDS.includes(options.kind)) invalid('未知对象类型');
  const rootFlags = options.trustedRoot !== undefined || options.trustedRootSha256 !== undefined;
  if (rootFlags && (!options.trustedRoot || !options.trustedRootSha256)) invalid('可信根路径与独立指纹必须同时提供');
  if (options.trustedRootSha256 !== undefined && !/^sha256:[0-9a-f]{64}$/.test(options.trustedRootSha256)) invalid('根指纹格式不合法');
  if (!options.verify && (rootFlags || options.previous || options.now || options.retiredApprovals.length)) invalid('验签选项必须配合 --verify');
  if (options.now !== undefined) {
    const text = options.now;
    const time = Date.parse(text);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(text) ||
        !Number.isSafeInteger(time) || time < 0 ||
        new Date(time).toISOString().replace('.000Z', 'Z') !== text) invalid('测试时钟必须是有效的 UTC 秒时间');
    options.now = time;
  }
  return options;
}
async function readBounded(path, maxBytes = JSON_LIMITS.maxBytes) {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const info = await handle.stat();
    if (!info.isFile()) throw new RegistryError('FILE_READ', '输入必须是普通文件');
    if (info.size > maxBytes) throw new RegistryError('JSON_LIMIT', '输入文件超过字节预算');
    const chunks = [];
    let total = 0;
    for (;;) {
      const chunk = Buffer.allocUnsafe(Math.min(65536, maxBytes - total + 1));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) throw new RegistryError('JSON_LIMIT', '读取中的文件超过字节预算');
      chunks.push(chunk.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks, total);
  } catch (error) {
    if (error instanceof RegistryError) throw error;
    throw new RegistryError('FILE_READ', '无法读取输入文件');
  } finally {
    if (handle) await handle.close();
  }
}
function inferredKind(document) {
  if (Object.hasOwn(document, 'action')) return 'submission';
  if (Object.hasOwn(document, 'signed')) {
    if (document.signed.type === 'manifest' && document.signatures.length === 1) return 'proposal';
    return document.signed.type;
  }
  return document.type ?? 'install-receipt';
}
async function check(args) {
  const options = optionsFor(args);
  const data = await readBounded(options.file);
  const document = parseStrictJSON(data, { canonical: true });
  validateDocument(document, { kind: options.kind });
  const kind = options.kind ?? inferredKind(document);
  if (!options.verify) {
    return {
      ok: true, kind, checks: ['canonical-json', 'structure'],
      signatureStatus: 'not-checked', bytes: data.length, sha256: await sha256(data),
    };
  }
  if (!['proposal', 'manifest', 'root', 'catalog-head', 'revocation-list'].includes(kind)) {
    invalid('此类型未提供 CLI 签名验收入口');
  }
  if (kind === 'proposal' && options.trustedRoot) invalid('提案只验证自带开发者公钥；根锚选项不适用');
  if (kind !== 'proposal' && !options.trustedRoot) invalid('验签必须提供可信根锚及其独立指纹');
  if (options.previous && !['catalog-head', 'revocation-list'].includes(kind)) invalid('previous 只适用于在线元数据');
  if (options.retiredApprovals.length && kind !== 'manifest') invalid('历史批准表只适用于 manifest');
  const verification = { now: options.now };
  if (options.trustedRoot) {
    const rootData = await readBounded(options.trustedRoot, 256 * 1024);
    await verifyReference(rootData, { sha256: options.trustedRootSha256, bytes: rootData.length }, { maxBytes: 256 * 1024 });
    verification.trustedRoot = parseStrictJSON(rootData, { canonical: true, maxBytes: 256 * 1024 });
    validateDocument(verification.trustedRoot, { kind: 'root' });
  }
  if (options.previous) verification.previous = await readBounded(options.previous, kind === 'catalog-head' ? 32 * 1024 : JSON_LIMITS.maxBytes);
  if (options.retiredApprovals.length) {
    verification.retiredApprovals = [];
    for (const path of options.retiredApprovals) verification.retiredApprovals.push(await readBounded(path));
  }
  const verify = { proposal: verifyProposal, manifest: verifyManifest, root: verifyRoot, 'catalog-head': acceptCatalogHead, 'revocation-list': acceptRevocationList }[kind];
  const result = await verify(data, verification);
  return {
    ok: true, kind, checks: ['canonical-json', 'structure', 'signature'],
    signatureStatus: kind === 'proposal' ? 'publisher-key-only' : 'root-authorized',
    bytes: result.bytes, sha256: result.sha256,
    ...(result.watermark ? { candidateWatermark: result.watermark } : {}),
    ...(result.transition ? { transition: result.transition, recoveryRequired: result.recoveryRequired } : {}),
  };
}

try {
  if (process.argv.length === 3 && process.argv[2] === '--help') {
    process.stdout.write(HELP + '\n');
  } else {
    process.stdout.write(JSON.stringify(await check(process.argv.slice(2))) + '\n');
  }
} catch (error) {
  const safe = error instanceof RegistryError ? error : new RegistryError('INTERNAL_ERROR', '检查未完成');
  process.stderr.write(JSON.stringify({ ok: false, error: { code: safe.code, message: safe.message, path: safe.path } }) + '\n');
  process.exitCode = 1;
}
