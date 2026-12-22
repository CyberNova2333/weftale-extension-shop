import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { canonicalize } from '../src/protocol/json.mjs';
import { publicKeyDescriptor, sha256Digest, signPackManifest } from '../src/cli/crypto.mjs';
import { crc32, readAllZipFiles, writeZip } from '../src/cli/zip.mjs';
import { inspectWeftaleZip } from '../src/cli/pack-inspect.mjs';

function buildPackZip({ manifest, extraFiles = {}, signWithKey, tamperSignature, useDeflate = false }) {
  const files = { ...extraFiles };
  const fileHashes = {};
  for (const [path, raw] of Object.entries(files)) {
    const bytes = raw instanceof Uint8Array ? raw : Buffer.from(raw, 'utf8');
    files[path] = bytes;
    fileHashes[path] = sha256Digest(bytes);
  }
  const packObj = { ...manifest, files: manifest.files ?? fileHashes };
  const packBytes = Buffer.from(canonicalize(packObj), 'utf8');
  files['pack.json'] = packBytes;
  if (signWithKey) {
    const sigObj = tamperSignature ? tamperSignature(packObj) : signPackManifest(packObj, signWithKey);
    files['signature.json'] = Buffer.from(canonicalize(sigObj), 'utf8');
  }
  if (!useDeflate) return writeZip(files);
  return buildCustomZip(Object.entries(files).map(([path, bytes]) => ({ path, bytes, method: 8 })));
}

function buildCustomZip(items) {
  const encoder = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const item of items) {
    const name = encoder.encode(item.path);
    const data = item.bytes instanceof Uint8Array ? item.bytes : Buffer.from(item.bytes, 'utf8');
    const comp = item.method === 8 ? deflateRawSync(data) : data;
    const crc = item.crc ?? crc32(data);
    const size = item.declaredSize ?? data.length;
    const compSize = item.declaredCompSize ?? comp.length;
    const flags = item.flags ?? 0x800;
    const versionMadeBy = item.versionMadeBy ?? 20;
    const externalAttrs = item.externalAttrs ?? 0;

    const lfh = Buffer.alloc(30 + name.length + comp.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(flags, 6);
    lfh.writeUInt16LE(item.method ?? 0, 8);
    lfh.writeUInt16LE(0x21, 12);
    lfh.writeUInt32LE(crc >>> 0, 14);
    lfh.writeUInt32LE(compSize >>> 0, 18);
    lfh.writeUInt32LE(size >>> 0, 22);
    lfh.writeUInt16LE(name.length, 26);
    name.forEach((b, i) => { lfh[30 + i] = b; });
    Buffer.from(comp).copy(lfh, 30 + name.length);

    const cdh = Buffer.alloc(46 + name.length + (item.extra?.length ?? 0));
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(versionMadeBy, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(flags, 8);
    cdh.writeUInt16LE(item.method ?? 0, 10);
    cdh.writeUInt16LE(0x21, 14);
    cdh.writeUInt32LE(crc >>> 0, 16);
    cdh.writeUInt32LE(compSize >>> 0, 20);
    cdh.writeUInt32LE(size >>> 0, 24);
    cdh.writeUInt16LE(name.length, 28);
    cdh.writeUInt16LE(item.extra?.length ?? 0, 30);
    cdh.writeUInt32LE(externalAttrs >>> 0, 38);
    cdh.writeUInt32LE(item.localOffset ?? offset, 42);
    name.forEach((b, i) => { cdh[46 + i] = b; });
    if (item.extra) Buffer.from(item.extra).copy(cdh, 46 + name.length);

    locals.push(lfh);
    centrals.push(cdh);
    offset += lfh.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(items.length, 8);
  eocd.writeUInt16LE(items.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cdBuf, eocd]));
}

describe('ZIP 安全解析与 Weftale 四档包取证', () => {
  it('接受合规的 datapack / resourcepack（含 DEFLATE）与精确 archiveHash', () => {
    const zip = buildPackZip({
      useDeflate: true,
      manifest: {
        format: 1,
        id: 'paper.studio-skin',
        version: '1.2.0',
        name: '纸艺主题皮肤',
        publisher: '纸艺工坊',
        kind: 'resourcepack',
        ir: 'adv@1',
        targets: ['stage@1'],
        caps: [],
        registers: [],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      extraFiles: {
        'assets/paper/skin/tokens.json': '{"accent":"#0969da"}',
      },
    });
    const res = inspectWeftaleZip(zip, { environments: ['browser', 'desktop'] });
    assert.equal(res.packageKind, 'resourcepack');
    assert.equal(res.units.length, 1);
    assert.equal(res.units[0].execution, 'data');
    assert.equal(res.units[0].permissions.persistence, null);
    assert.match(res.units[0].archiveHash, /^sha256:[0-9a-f]{64}$/);
  });

  it('接受合法签名的 plugin / isolated-codec / mod / bundle 并拒绝 Ed25519 与伪造分类', () => {
    const { privateKey } = generateKeyPairSync('ml-dsa-65');
    const pub = publicKeyDescriptor(privateKey);

    // 1. isolated-codec plugin
    const codecZip = buildPackZip({
      signWithKey: privateKey,
      manifest: {
        format: 1,
        id: 'paper.codec-txt',
        version: '1.0.0',
        name: 'TXT 译码器',
        publisher: '纸艺工坊',
        kind: 'plugin',
        entry: 'code/index.mjs',
        persistence: 'none',
        targets: ['translate@1'],
        caps: [{ name: 'caps:raw-bytes', optional: false }],
        budget: { archiveBytes: 1024 * 1024 },
        registers: [{ slot: 'translate:codec@1', name: 'txt-codec', formats: ['txt'] }],
        writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
      },
      extraFiles: { 'code/index.mjs': 'export const formats = ["txt"];' },
    });
    const codecRes = inspectWeftaleZip(codecZip, { expectedPublisherKeyId: pub.keyId });
    assert.equal(codecRes.units[0].execution, 'isolated-codec');
    assert.equal(codecRes.unitSignatures[0].fingerprint, pub.keyId);

    // 2. bundle (resourcepack + signed mod)
    const modPack = {
      format: 1, id: 'paper.mod-extra', version: '1.0.0', name: '扩展 Mod', publisher: '纸艺工坊',
      kind: 'mod', entry: 'code/mod.mjs', persistence: 'public',
      targets: ['scriptplay@1'], caps: [], budget: { archiveBytes: 1024 * 1024 },
      registers: [],
      writes: { hooks: [{ slot: 'script:step', phase: 'after' }], intercepts: [], isolateProvides: [], invokes: ['save:slots#read'] },
      files: { 'code/mod.mjs': sha256Digest(Buffer.from('export function apply(){}', 'utf8')) },
    };
    const modSig = signPackManifest(modPack, privateKey);
    const rpPack = {
      format: 1, id: 'paper.data-extra', version: '1.0.0', name: '扩展数据', publisher: '纸艺工坊',
      kind: 'datapack', ir: 'adv@1', targets: ['scriptplay@1'], caps: [], registers: [],
      writes: { hooks: [], intercepts: [], isolateProvides: [] },
      files: { 'data/intro.json': sha256Digest(Buffer.from('{"id":"intro"}', 'utf8')) },
    };
    const bundleZip = writeZip({
      'pack.json': Buffer.from(canonicalize({
        format: 1, id: 'paper.bundle-pack', version: '1.0.0', name: '整项目包', publisher: '纸艺工坊',
        kind: 'bundle', units: ['units/data', 'units/mod'],
      })),
      'units/data/pack.json': Buffer.from(canonicalize(rpPack)),
      'units/data/data/intro.json': Buffer.from('{"id":"intro"}'),
      'units/mod/pack.json': Buffer.from(canonicalize(modPack)),
      'units/mod/signature.json': Buffer.from(canonicalize(modSig)),
      'units/mod/code/mod.mjs': Buffer.from('export function apply(){}'),
    });
    const bundleRes = inspectWeftaleZip(bundleZip, { environments: ['browser'], expectedPublisherKeyId: pub.keyId });
    assert.equal(bundleRes.packageKind, 'bundle');
    assert.equal(bundleRes.units[0].execution, 'data');
    assert.equal(bundleRes.units[1].execution, 'trusted-realm');

    // 3. 拒绝 Ed25519 与无签名代码单元
    const { privateKey: edPriv, publicKey: edPub } = generateKeyPairSync('ed25519');
    void edPriv;
    const edRaw = edPub.export({ format: 'der', type: 'spki' }).subarray(-32);
    const edZip = buildPackZip({
      signWithKey: privateKey,
      tamperSignature: () => ({
        alg: 'ed25519',
        publicKey: Buffer.from(edRaw).toString('base64'),
        signature: Buffer.alloc(64).toString('base64'),
      }),
      manifest: {
        format: 1, id: 'paper.legacy-ed', version: '1.0.0', name: '旧算法', publisher: 'x',
        kind: 'plugin', entry: 'code/a.mjs', persistence: 'none',
        targets: [], caps: [], budget: { archiveBytes: 1024 }, registers: [],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      extraFiles: { 'code/a.mjs': 'export default 1;' },
    });
    assert.throws(() => inspectWeftaleZip(edZip), err => err.code === 'PACK_SIGNATURE_INVALID');

    const unsignedPlugin = buildPackZip({
      manifest: {
        format: 1, id: 'paper.unsigned-code', version: '1.0.0', name: '无签名', publisher: 'x',
        kind: 'plugin', entry: 'code/a.mjs', persistence: 'none',
        targets: [], caps: [], budget: { archiveBytes: 1024 }, registers: [],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      extraFiles: { 'code/a.mjs': 'export default 1;' },
    });
    assert.throws(() => inspectWeftaleZip(unsignedPlugin), err => err.code === 'PACK_SIGNATURE_INVALID');
  });

  it('拦截 ZIP 恶意构造：压缩炸弹、加密、符号链接、路径穿越、大小写撞车、assets/sui 与保留命名空间', () => {
    // 压缩炸弹 (> 50:1)
    const zeroes = Buffer.alloc(10000, 0);
    const bombZip = buildCustomZip([{ path: 'data/big.bin', bytes: zeroes, method: 8 }]);
    assert.throws(() => readAllZipFiles(bombZip), err => err.code === 'ZIP_BUDGET');

    // 欺骗声明解压长度的炸弹
    const lyingZip = buildCustomZip([{ path: 'data/lie.bin', bytes: Buffer.alloc(200, 65), method: 8, declaredSize: 5 }]);
    assert.throws(() => readAllZipFiles(lyingZip), err => err.code === 'ZIP_BUDGET');

    // 加密条目
    const encZip = buildCustomZip([{ path: 'pack.json', bytes: '{}', flags: 0x801 }]);
    assert.throws(() => readAllZipFiles(encZip), /加密/);

    // Unix 符号链接
    const symZip = buildCustomZip([{
      path: 'data/link', bytes: '/etc/passwd',
      versionMadeBy: (3 << 8) | 20, externalAttrs: (0o120777 << 16) >>> 0,
    }]);
    assert.throws(() => readAllZipFiles(symZip), /符号链接/);

    // 路径穿越与大小写撞车
    assert.throws(() => readAllZipFiles(buildCustomZip([{ path: '../evil.txt', bytes: 'x' }])), err => err.code === 'ZIP_INVALID');
    assert.throws(() => readAllZipFiles(buildCustomZip([
      { path: 'data/A.json', bytes: '1' },
      { path: 'data/a.json', bytes: '2' },
    ])), /大小写冲突/);

    // assets/sui/ 大小写变体
    const suiZip = buildPackZip({
      manifest: {
        format: 1, id: 'paper.sui-bad', version: '1.0.0', name: 'Bad', publisher: 'x',
        kind: 'resourcepack', ir: 'adv@1', targets: [], caps: [], registers: [],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      extraFiles: { 'assets/SUI/override.png': 'x' },
    });
    assert.throws(() => inspectWeftaleZip(suiZip), err => err.code === 'PACK_POLICY_REJECTED');

    // flagNamespaces 保留核心命名空间
    const flagZip = buildPackZip({
      manifest: {
        format: 1, id: 'paper.flag-bad', version: '1.0.0', name: 'Bad', publisher: 'x',
        kind: 'datapack', ir: 'adv@1', targets: [], caps: [], registers: [],
        flagNamespaces: ['core'],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      extraFiles: { 'data/a.json': '{}' },
    });
    assert.throws(() => inspectWeftaleZip(flagZip), err => err.code === 'PACK_POLICY_REJECTED');
  });

  it('拦截浏览器包引入 node:/@tauri-apps/ 及远程 import，标记 eval 为需复核', () => {
    const { privateKey } = generateKeyPairSync('ml-dsa-65');
    const makePlugin = code => buildPackZip({
      signWithKey: privateKey,
      manifest: {
        format: 1, id: 'paper.code-scan', version: '1.0.0', name: 'Scan', publisher: 'p',
        kind: 'plugin', entry: 'code/index.mjs', persistence: 'none',
        targets: [], caps: [], budget: { archiveBytes: 1024 * 1024 }, registers: [],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      extraFiles: { 'code/index.mjs': code },
    });

    assert.throws(() => inspectWeftaleZip(makePlugin('import fs from "node:fs";'), { environments: ['browser'] }),
      err => err.code === 'PACK_COMPAT_REJECTED');
    assert.throws(() => inspectWeftaleZip(makePlugin('const m = await import("https://cdn.example/x.js");'), { environments: ['desktop'] }),
      err => err.code === 'PACK_POLICY_REJECTED');

    const evalRes = inspectWeftaleZip(makePlugin('export const x = eval("1+1");'), { environments: ['browser'] });
    assert.equal(evalRes.codeFindings.length, 1);
    assert.equal(evalRes.codeFindings[0].code, 'DYNAMIC_CODE_SYNTAX');
  });

  it('C-3/H-13：ZIP 查验拒绝 datapack 声明 invokes 与跨命名空间组合包子单元，允许 plugin 保留 invokes', () => {
    const { privateKey } = generateKeyPairSync('ml-dsa-65');

    const dataWithInvokes = buildPackZip({
      manifest: {
        format: 1, id: 'paper.data-invokes', version: '1.0.0', name: 'Bad Data', publisher: 'p',
        kind: 'datapack', ir: 'adv@1', targets: [], caps: [], registers: [],
        writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: ['platform:settings#read'] },
      },
      extraFiles: { 'data/a.json': '{}' },
    });
    assert.throws(() => inspectWeftaleZip(dataWithInvokes), err => err.code === 'PACK_INVALID');

    const pluginWithInvokes = buildPackZip({
      signWithKey: privateKey,
      manifest: {
        format: 1, id: 'paper.plugin-invokes', version: '1.0.0', name: 'Good Plugin', publisher: 'p',
        kind: 'plugin', entry: 'code/index.mjs', persistence: 'none',
        targets: ['platform@1'], caps: [], budget: { archiveBytes: 1024 * 1024 }, registers: [],
        writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: ['platform:settings#read'] },
      },
      extraFiles: { 'code/index.mjs': 'export const ok = true;' },
    });
    const inspected = inspectWeftaleZip(pluginWithInvokes, { environments: ['browser'] });
    assert.equal(inspected.packageKind, 'plugin');
    assert.deepEqual(inspected.units[0].permissions.writes.invokes, ['platform:settings#read']);

    const childManifest = {
      format: 1, id: 'other.hijack', version: '1.0.0', name: 'Hijack', publisher: 'p',
      kind: 'datapack', ir: 'adv@1', targets: [], caps: [], registers: [],
      writes: { hooks: [], intercepts: [], isolateProvides: [] },
    };
    const childFileBytes = Buffer.from('{}', 'utf8');
    const childPackBytes = Buffer.from(canonicalize({
      ...childManifest,
      files: { 'data/a.json': sha256Digest(childFileBytes) },
    }), 'utf8');
    const rootPackBytes = Buffer.from(canonicalize({
      format: 1, id: 'paper.bundle', version: '1.0.0', name: 'Bundle', publisher: 'p',
      kind: 'bundle', units: ['sub'],
    }), 'utf8');
    const crossNsBundle = writeZip({
      'pack.json': rootPackBytes,
      'sub/pack.json': childPackBytes,
      'sub/data/a.json': childFileBytes,
    });
    assert.throws(() => inspectWeftaleZip(crossNsBundle), err => err.code === 'PACK_INVALID');
  });

  it('安全向 Medium: 拒绝 LFH/CDH 失配、区段重叠、Unicode NFC 撞车、Bidi 发布者名并标记间接动态执行', () => {
    // 1. LFH 与 CDH 文件名不一致
    const badNameZip = buildCustomZip([{ path: 'data/a.json', bytes: '{}' }]);
    const lfhNamePos = 30;
    const tamperedName = new Uint8Array(badNameZip);
    tamperedName[lfhNamePos + 5] = 'b'.charCodeAt(0);
    assert.throws(() => readAllZipFiles(tamperedName), err => err.code === 'ZIP_INVALID' && /文件名不一致/.test(err.message));

    // 2. LFH 与 CDH 元数据（大小）不一致
    const badMetaZip = new Uint8Array(badNameZip);
    new DataView(badMetaZip.buffer).setUint32(22, 999, true);
    assert.throws(() => readAllZipFiles(badMetaZip), err => err.code === 'ZIP_INVALID' && /元数据不一致/.test(err.message));

    // 3. 条目字节区段重叠（两个 CDH 指向同一 LFH 或重叠偏移）
    const overlapZip = buildCustomZip([
      { path: 'data/a.json', bytes: '{"x":1}' },
      { path: 'data/b.json', bytes: '{"x":2}', localOffset: 0 },
    ]);
    assert.throws(() => readAllZipFiles(overlapZip), err => err.code === 'ZIP_INVALID');

    // 4. Unicode NFC 与 NFD 路径冲突
    const nfcNfdZip = buildCustomZip([
      { path: 'data/caf\u00e9.json', bytes: '{}' },
      { path: 'data/cafe\u0301.json', bytes: '{}' },
    ]);
    assert.throws(() => readAllZipFiles(nfcNfdZip), err => err.code === 'ZIP_INVALID' && /Unicode NFC/.test(err.message));

    // 5. Bidi 控制符发布者名拒止 & 静态远程 import 拒止 & 间接 eval / 非常量动态 import 标记
    const { privateKey } = generateKeyPairSync('ml-dsa-65');
    const bidiPack = buildPackZip({
      manifest: {
        format: 1, id: 'paper.bidi-test', version: '1.0.0', name: 'Normal', publisher: 'Good\u202eEvil',
        kind: 'datapack', ir: 'adv@1', targets: [], caps: [], registers: [],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      extraFiles: { 'data/a.json': '{}' },
    });
    assert.throws(() => inspectWeftaleZip(bidiPack), err => err.code === 'PACK_POLICY_REJECTED');

    const staticRemoteImport = buildPackZip({
      signWithKey: privateKey,
      manifest: {
        format: 1, id: 'paper.remote-import', version: '1.0.0', name: 'Remote', publisher: 'Paper',
        kind: 'plugin', entry: 'code/index.mjs', persistence: 'none',
        targets: ['stage@1'], caps: [], budget: { archiveBytes: 1024 * 1024 }, registers: [],
        writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
      },
      extraFiles: { 'code/index.mjs': 'import x from "https://evil.example/a.mjs"; export default x;' },
    });
    assert.throws(() => inspectWeftaleZip(staticRemoteImport, { environments: ['browser'] }), err => err.code === 'PACK_POLICY_REJECTED');

    const indirectDynamic = buildPackZip({
      signWithKey: privateKey,
      manifest: {
        format: 1, id: 'paper.indirect-eval', version: '1.0.0', name: 'Dyn', publisher: 'Paper',
        kind: 'plugin', entry: 'code/index.mjs', persistence: 'none',
        targets: ['stage@1'], caps: [], budget: { archiveBytes: 1024 * 1024 }, registers: [],
        writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
      },
      extraFiles: { 'code/index.mjs': 'export function f(p){ const g = (0, eval)("1"); return import(p); }' },
    });
    const dynRes = inspectWeftaleZip(indirectDynamic, { environments: ['browser'] });
    const codes = dynRes.codeFindings.map(f => f.code);
    assert.ok(codes.includes('DYNAMIC_CODE_SYNTAX'));
    assert.ok(codes.includes('DYNAMIC_IMPORT_SYNTAX'));
  });
});
