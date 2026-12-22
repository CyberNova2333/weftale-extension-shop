/**
 * 有界、抗压缩炸弹与路径穿越的 ZIP 读取/写出器（对齐 weftale/src/shared/zip.ts 与 registry-v1 预算）。
 * 仅允许 STORE (0) 与 DEFLATE (8)，拒绝 ZIP64、分卷、加密、符号链接与路径碰撞。
 */
import { inflateRawSync } from 'node:zlib';
import { fail } from '../protocol/errors.mjs';

export const DEFAULT_ZIP_LIMITS = Object.freeze({
  archiveBytes: 256 * 1024 * 1024,
  extractedBytes: 512 * 1024 * 1024,
  fileBytes: 64 * 1024 * 1024,
  fileCount: 10_000,
  ratio: 50,
});

const EOCD_SIG = 0x06054b50;
const CDH_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const CD_ENTRY_MAX = 46 + 3 * 0xffff;
const PACK_PATH_SEGMENTS = 32;
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

const encoder = new TextEncoder();
const utf8Fatal = new TextDecoder('utf-8', { fatal: true });

export function copyZipBytes(input, maxBytes = DEFAULT_ZIP_LIMITS.archiveBytes) {
  if (typeof SharedArrayBuffer !== 'undefined' &&
      (input instanceof SharedArrayBuffer || (ArrayBuffer.isView(input) && input.buffer instanceof SharedArrayBuffer))) {
    fail('ZIP_INVALID', '不接受共享内存 ZIP 视图');
  }
  const view = input instanceof Uint8Array
    ? input
    : ArrayBuffer.isView(input)
      ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
      : input instanceof ArrayBuffer
        ? new Uint8Array(input)
        : null;
  if (!view) fail('ZIP_INVALID', 'ZIP 输入必须是字节数组');
  if (view.byteLength > maxBytes) fail('ZIP_BUDGET', `ZIP 归档大小超出上限 (${maxBytes} bytes)`);
  return new Uint8Array(view);
}

export function isSafeRelativePath(path) {
  if (typeof path !== 'string' || !path || path.startsWith('/') || path.includes('\\') || path.includes('\0')) {
    return false;
  }
  if (/^[A-Za-z]:/.test(path)) return false;
  const parts = path.split('/');
  if (parts.length > PACK_PATH_SEGMENTS) return false;
  return parts.every(seg => seg !== '' && seg !== '.' && seg !== '..');
}

export function isPortablePath(path) {
  if (!isSafeRelativePath(path) || /[:<>"|?*\u0000-\u001f\u007f]/.test(path)) return false;
  return path.split('/').every(seg => !/[ .]$/.test(seg) && !RESERVED_NAME.test(seg.split('.')[0]));
}

export function isSecureUiPath(path) {
  return typeof path === 'string' && path.toLowerCase().startsWith('assets/sui/');
}

let crcTable;
export function crc32(data) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function hasZip64Extra(extraView) {
  let offset = 0;
  while (offset + 4 <= extraView.byteLength) {
    const headerId = extraView.getUint16(offset, true);
    const dataSize = extraView.getUint16(offset + 2, true);
    if (headerId === 0x0001) return true;
    offset += 4 + dataSize;
  }
  return false;
}

function mergedLimits(custom) {
  if (!custom) return DEFAULT_ZIP_LIMITS;
  const out = {};
  for (const key of Object.keys(DEFAULT_ZIP_LIMITS)) {
    const val = custom[key] ?? DEFAULT_ZIP_LIMITS[key];
    if (!Number.isFinite(val) || val <= 0 || val > DEFAULT_ZIP_LIMITS[key]) {
      fail('ZIP_BUDGET', `ZIP 预算字段 ${key} 非法或超出上限`);
    }
    out[key] = val;
  }
  return out;
}

export function readZipEntries(zipInput, limitsInput) {
  const limits = mergedLimits(limitsInput);
  const bytes = copyZipBytes(zipInput, limits.archiveBytes);
  if (bytes.length < 22) fail('ZIP_INVALID', '不是有效的 ZIP 归档');

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minOffset = Math.max(0, bytes.length - (22 + 0xffff));
  let eocd = -1;
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (dv.getUint32(i, true) === EOCD_SIG) {
      const commentLen = dv.getUint16(i + 20, true);
      if (i + 22 + commentLen === bytes.length) {
        eocd = i;
        break;
      }
    }
  }
  if (eocd < 0) fail('ZIP_INVALID', '找不到有效 ZIP 中央目录结束记录');

  const disk = dv.getUint16(eocd + 4, true);
  const cdDisk = dv.getUint16(eocd + 6, true);
  const entriesOnDisk = dv.getUint16(eocd + 8, true);
  const total = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (disk !== 0 || cdDisk !== 0 || entriesOnDisk !== total) fail('ZIP_INVALID', '不支持分卷 ZIP 归档');
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    fail('ZIP_INVALID', '不支持 ZIP64 归档');
  }
  if (cdOffset + cdSize > eocd) fail('ZIP_INVALID', '中央目录偏移或大小越界');
  if (cdSize > total * CD_ENTRY_MAX) fail('ZIP_INVALID', '中央目录长度与条目数不符');
  if (total > limits.fileCount) fail('ZIP_BUDGET', `ZIP 文件数超出上限 (${limits.fileCount})`);

  const entries = [];
  const spans = [];
  const seenExact = new Set();
  const seenLower = new Set();
  const seenNfcLower = new Set();
  let sumExtracted = 0;
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;

  for (let n = 0; n < total; n++) {
    if (pos + 46 > cdEnd || dv.getUint32(pos, true) !== CDH_SIG) {
      fail('ZIP_INVALID', 'ZIP 中央目录条目损坏');
    }
    const versionMadeBy = dv.getUint16(pos + 4, true);
    const flags = dv.getUint16(pos + 8, true);
    const method = dv.getUint16(pos + 10, true);
    const crc = dv.getUint32(pos + 16, true);
    const compressedSize = dv.getUint32(pos + 20, true);
    const size = dv.getUint32(pos + 24, true);
    const nameLen = dv.getUint16(pos + 28, true);
    const extraLen = dv.getUint16(pos + 30, true);
    const commentLen = dv.getUint16(pos + 32, true);
    const externalAttrs = dv.getUint32(pos + 38, true);
    const localHeaderOffset = dv.getUint32(pos + 42, true);

    const headerEnd = pos + 46 + nameLen + extraLen + commentLen;
    if (headerEnd > cdEnd) fail('ZIP_INVALID', 'ZIP 中央目录条目越界');

    if (size === 0xffffffff || compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      fail('ZIP_INVALID', '不支持 ZIP64 条目');
    }
    if (extraLen > 0 && hasZip64Extra(new DataView(bytes.buffer, bytes.byteOffset + pos + 46 + nameLen, extraLen))) {
      fail('ZIP_INVALID', '不支持 ZIP64 扩展字段');
    }
    if (flags & 0x1) fail('ZIP_INVALID', '不支持加密 ZIP 条目');

    // Unix (creator 3) file type bits in upper 16 bits of external attributes: S_IFLNK = 0120000
    if ((versionMadeBy >>> 8) === 3 && ((externalAttrs >>> 16) & 0o170000) === 0o120000) {
      fail('ZIP_INVALID', '禁止在 ZIP 中包含符号链接');
    }

    let path;
    try {
      path = utf8Fatal.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    } catch {
      fail('ZIP_INVALID', 'ZIP 条目文件名不是合法 UTF-8');
    }
    if (!(flags & 0x800) && /[^\x20-\x7e]/.test(path)) {
      fail('ZIP_INVALID', '非 ASCII ZIP 条目名必须设置 UTF-8 标志');
    }

    pos = headerEnd;

    const isDir = path.endsWith('/');
    const targetPath = isDir ? path.slice(0, -1) : path;
    if (!isPortablePath(targetPath)) {
      fail('ZIP_INVALID', `ZIP 条目路径不安全或跨平台不兼容：${path}`);
    }
    if (isDir) continue;

    const nfcLower = path.normalize('NFC').toLowerCase();
    if (seenExact.has(path) || seenLower.has(path.toLowerCase()) || seenNfcLower.has(nfcLower)) {
      fail('ZIP_INVALID', `ZIP 存在重名、大小写冲突或 Unicode NFC 冲突条目：${path}`);
    }
    seenExact.add(path);
    seenLower.add(path.toLowerCase());
    seenNfcLower.add(nfcLower);

    if (method !== 0 && method !== 8) {
      fail('ZIP_INVALID', `不支持的 ZIP 压缩方式 (${method})：${path}`);
    }
    if (method === 0 && compressedSize !== size) {
      fail('ZIP_INVALID', `STORE 条目压缩大小与未压缩大小不符：${path}`);
    }
    if (size > limits.fileBytes) {
      fail('ZIP_BUDGET', `单文件体积超出上限：${path}`);
    }
    const ratio = compressedSize === 0 ? (size > 0 ? Infinity : 0) : size / compressedSize;
    if (ratio > limits.ratio) {
      fail('ZIP_BUDGET', `ZIP 条目压缩比超出上限：${path}`);
    }
    sumExtracted += size;
    if (sumExtracted > limits.extractedBytes) {
      fail('ZIP_BUDGET', `ZIP 解压后总体积超出上限 (${limits.extractedBytes} bytes)`);
    }
    // 校验本地文件头（LFH）与中央目录（CDH）一致性并记录字节区段防止重叠伪造
    if (localHeaderOffset + 30 > cdOffset || dv.getUint32(localHeaderOffset, true) !== LFH_SIG) {
      fail('ZIP_INVALID', `ZIP 本地文件头损坏或越界：${path}`);
    }
    const lfhFlags = dv.getUint16(localHeaderOffset + 6, true);
    if (lfhFlags & 0x1) fail('ZIP_INVALID', `ZIP 本地条目存在加密标记：${path}`);
    const lfhMethod = dv.getUint16(localHeaderOffset + 8, true);
    if (lfhMethod !== method) {
      fail('ZIP_INVALID', `ZIP 本地文件头与中央目录压缩方式不一致：${path}`);
    }
    const lfhCrc = dv.getUint32(localHeaderOffset + 14, true);
    const lfhCompSize = dv.getUint32(localHeaderOffset + 18, true);
    const lfhSize = dv.getUint32(localHeaderOffset + 22, true);
    const lfhNameLen = dv.getUint16(localHeaderOffset + 26, true);
    const lfhExtraLen = dv.getUint16(localHeaderOffset + 28, true);
    const dataOffset = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const spanEnd = dataOffset + compressedSize;
    if (spanEnd > cdOffset) {
      fail('ZIP_INVALID', `ZIP 本地条目数据越界：${path}`);
    }
    if (lfhExtraLen > 0 && hasZip64Extra(new DataView(bytes.buffer, bytes.byteOffset + localHeaderOffset + 30 + lfhNameLen, lfhExtraLen))) {
      fail('ZIP_INVALID', `不支持本地文件头 ZIP64 扩展字段：${path}`);
    }
    let lfhPath;
    try {
      lfhPath = utf8Fatal.decode(bytes.subarray(localHeaderOffset + 30, localHeaderOffset + 30 + lfhNameLen));
    } catch {
      fail('ZIP_INVALID', `ZIP 本地文件头文件名非合法 UTF-8：${path}`);
    }
    if (lfhPath !== path) {
      fail('ZIP_INVALID', `ZIP 本地文件头与中央目录文件名不一致：${path}`);
    }
    if ((lfhFlags & 0x8) === 0) {
      if (lfhCrc !== crc || lfhCompSize !== compressedSize || lfhSize !== size) {
        fail('ZIP_INVALID', `ZIP 本地文件头与中央目录元数据不一致：${path}`);
      }
    }
    spans.push({ start: localHeaderOffset, end: spanEnd, path });
    entries.push({ path, size, compressedSize, method, crc32: crc, localHeaderOffset });
  }
  if (pos !== cdEnd) fail('ZIP_INVALID', 'ZIP 中央目录长度与解析字节不符');
  spans.sort((a, b) => a.start - b.start);
  for (let i = 1; i < spans.length; i++) {
    if (spans[i].start < spans[i - 1].end) {
      fail('ZIP_INVALID', `ZIP 条目字节区段重叠：${spans[i - 1].path} 与 ${spans[i].path}`);
    }
  }
  return { bytes, entries, extractedBytes: sumExtracted, limits };
}

export function extractZipEntry(bytes, entry) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (entry.localHeaderOffset + 30 > bytes.length || dv.getUint32(entry.localHeaderOffset, true) !== LFH_SIG) {
    fail('ZIP_INVALID', `本地文件头损坏：${entry.path}`);
  }
  const lfhFlags = dv.getUint16(entry.localHeaderOffset + 6, true);
  if (lfhFlags & 0x1) fail('ZIP_INVALID', `本地条目存在加密标记：${entry.path}`);
  const lfhMethod = dv.getUint16(entry.localHeaderOffset + 8, true);
  if (lfhMethod !== entry.method) fail('ZIP_INVALID', `本地文件头与目录压缩方式不一致：${entry.path}`);
  const nameLen = dv.getUint16(entry.localHeaderOffset + 26, true);
  const extraLen = dv.getUint16(entry.localHeaderOffset + 28, true);
  const dataOffset = entry.localHeaderOffset + 30 + nameLen + extraLen;
  if (dataOffset + entry.compressedSize > bytes.length) {
    fail('ZIP_INVALID', `条目载荷越界：${entry.path}`);
  }
  let lfhPath;
  try {
    lfhPath = utf8Fatal.decode(bytes.subarray(entry.localHeaderOffset + 30, entry.localHeaderOffset + 30 + nameLen));
  } catch {
    fail('ZIP_INVALID', `本地文件头文件名非合法 UTF-8：${entry.path}`);
  }
  if (lfhPath !== entry.path) fail('ZIP_INVALID', `本地文件头与目录文件名不一致：${entry.path}`);
  if ((lfhFlags & 0x8) === 0) {
    const lfhCrc = dv.getUint32(entry.localHeaderOffset + 14, true);
    const lfhCompSize = dv.getUint32(entry.localHeaderOffset + 18, true);
    const lfhSize = dv.getUint32(entry.localHeaderOffset + 22, true);
    if (lfhCrc !== entry.crc32 || lfhCompSize !== entry.compressedSize || lfhSize !== entry.size) {
      fail('ZIP_INVALID', `本地文件头与目录元数据不一致：${entry.path}`);
    }
  }
  const compressed = bytes.subarray(dataOffset, dataOffset + entry.compressedSize);
  let data;
  if (entry.method === 0) {
    data = new Uint8Array(compressed);
  } else {
    try {
      const out = inflateRawSync(compressed, { maxOutputLength: entry.size + 1 });
      data = new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
    } catch (err) {
      if (err?.code === 'ERR_BUFFER_TOO_LARGE') {
        fail('ZIP_BUDGET', `条目实际解压字节超出目录声明：${entry.path}`);
      }
      fail('ZIP_INVALID', `DEFLATE 解压失败：${entry.path}`);
    }
  }
  if (data.length !== entry.size) {
    fail('ZIP_INVALID', `实际解压长度与目录不符：${entry.path}`);
  }
  if (crc32(data) !== entry.crc32) {
    fail('ZIP_INVALID', `CRC32 校验失败：${entry.path}`);
  }
  return data;
}

export function readAllZipFiles(zipInput, limitsInput) {
  const { bytes, entries, extractedBytes, limits } = readZipEntries(zipInput, limitsInput);
  const files = new Map();
  let actualExtracted = 0;
  for (const entry of entries) {
    const content = extractZipEntry(bytes, entry);
    actualExtracted += content.length;
    if (actualExtracted > limits.extractedBytes) {
      fail('ZIP_BUDGET', '解压总量超过预算');
    }
    files.set(entry.path, content);
  }
  return { zipBytes: bytes, entries, files, extractedBytes };
}

/** 构造确定性 STORE ZIP，按字典序排列文件路径并检查跨平台兼容性。 */
export function writeZip(filesInput) {
  const rawEntries = filesInput instanceof Map ? [...filesInput.entries()] : Object.entries(filesInput);
  rawEntries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const seenLower = new Set();
  const seenNfcLower = new Set();
  const entries = [];
  let localSize = 0;
  let centralSize = 0;

  for (const [path, dataRaw] of rawEntries) {
    if (!isPortablePath(path) || /[\uD800-\uDFFF]/u.test(path)) {
      fail('ZIP_INVALID', `写入 ZIP 的路径不合法：${path}`);
    }
    const lower = path.toLowerCase();
    const nfcLower = path.normalize('NFC').toLowerCase();
    if (seenLower.has(lower) || seenNfcLower.has(nfcLower)) fail('ZIP_INVALID', `写入 ZIP 存在大小写或 Unicode NFC 冲突：${path}`);
    seenLower.add(lower);
    seenNfcLower.add(nfcLower);
    const bytes = dataRaw instanceof Uint8Array ? dataRaw : new Uint8Array(dataRaw);
    const name = encoder.encode(path);
    if (name.length > 0xffff || bytes.length > DEFAULT_ZIP_LIMITS.fileBytes) {
      fail('ZIP_BUDGET', `ZIP 条目名称或大小超限：${path}`);
    }
    const local = localSize;
    localSize += 30 + name.length + bytes.length;
    centralSize += 46 + name.length;
    entries.push({ local, name, bytes });
  }
  if (entries.length >= 0xffff || localSize + centralSize + 22 > DEFAULT_ZIP_LIMITS.archiveBytes) {
    fail('ZIP_BUDGET', '写入 ZIP 条目数或总体积超限');
  }

  const out = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(out.buffer);
  let central = localSize;
  for (const { local, name, bytes } of entries) {
    const crc = crc32(bytes);
    for (const start of [local + 4, central + 6]) {
      view.setUint16(start, 20, true);
      view.setUint16(start + 2, 0x800, true);
      view.setUint16(start + 8, 0x21, true);
      view.setUint32(start + 10, crc, true);
      view.setUint32(start + 14, bytes.length, true);
      view.setUint32(start + 18, bytes.length, true);
      view.setUint16(start + 22, name.length, true);
    }
    view.setUint32(local, LFH_SIG, true);
    out.set(name, local + 30);
    out.set(bytes, local + 30 + name.length);
    view.setUint32(central, CDH_SIG, true);
    view.setUint16(central + 4, 20, true);
    view.setUint32(central + 42, local, true);
    out.set(name, central + 46);
    central += 46 + name.length;
  }
  view.setUint32(central, EOCD_SIG, true);
  view.setUint16(central + 8, entries.length, true);
  view.setUint16(central + 10, entries.length, true);
  view.setUint32(central + 12, centralSize, true);
  view.setUint32(central + 16, localSize, true);
  return out;
}
