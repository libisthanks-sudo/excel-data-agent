import { Inflate } from 'fflate';
import { AppError } from '../errors';
import { sniffContainer } from './sniff';

/**
 * 解析前护栏（ADR-005；评审 P1-2、P2-5、P2-7）：
 * 必须在 XLSX.read 之前完成；超限抛 FILE_TOO_COMPLEX，且不调用解析库。
 *
 * - xlsx：解析 ZIP 中央目录汇总声明解压体积 upfront 拒绝；随后逐条目流式解压（不保留内容），
 *   累计**实际解压字节数**并在超过上限时立即中止；worksheet XML 交叉校验 `<dimension>` 与
 *   中央目录声明的未压缩大小（明显不匹配/缺失则流式计数 `<c` 起始标签并提前中止）；
 * - xls：解析 OLE CFB 头/目录完整性、检测加密标记（EncryptedPackage/EncryptionInfo）、
 *   校验 Workbook/Book 流大小（≤ 文件大小与解压上限）；不扫描 BIFF 记录（P2-7 简化）。
 */

/** A9 初值（T7 用真实 20 MB 夹具实测后校准，记录于 tests/perf/report.json 与 nfr.md §2.5） */
export const MAX_DECOMPRESSED_BYTES = 200 * 1024 * 1024;
export const MAX_ESTIMATED_CELLS = 6_000_000;

/** 交叉校验系数：每个单元格的 XML 至少占用若干字节；超过合理上限则视为 dimension 不可信 */
const MIN_XML_BYTES_PER_CELL = 4;
const MAX_XML_BYTES_PER_CELL = 1024;

export interface GuardLimits {
  maxDecompressedBytes: number;
  maxEstimatedCells: number;
}

export interface GuardResult {
  container: 'zip' | 'ole';
  encrypted: boolean;
  decompressedBytes?: number;
  estimatedCells?: number;
}

const DEFAULT_LIMITS: GuardLimits = {
  maxDecompressedBytes: MAX_DECOMPRESSED_BYTES,
  maxEstimatedCells: MAX_ESTIMATED_CELLS,
};

interface ZipEntry {
  name: string;
  compression: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  encrypted: boolean;
}

function readU16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function readU32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

/** 解析 ZIP 中央目录（不依赖 fflate 整份解压） */
export function parseZipCentralDirectory(bytes: Uint8Array): ZipEntry[] {
  if (bytes.length < 22) throw new AppError('CORRUPT_FILE', 'ZIP too short');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const searchStart = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= searchStart; i -= 1) {
    if (readU32(view, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new AppError('CORRUPT_FILE', 'ZIP EOCD not found');
  const totalEntries = readU16(view, eocd + 10);
  const cdSize = readU32(view, eocd + 12);
  const cdOffset = readU32(view, eocd + 16);
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff || totalEntries === 0xffff) {
    // ZIP64：文件体量远小于 4GB，结构异常或刻意构造的膨胀文件
    throw new AppError('FILE_TOO_COMPLEX', 'ZIP64 archive');
  }
  if (cdOffset + cdSize > bytes.length) throw new AppError('CORRUPT_FILE', 'ZIP central directory out of bounds');

  const entries: ZipEntry[] = [];
  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > bytes.length || readU32(view, pos) !== 0x02014b50) {
      throw new AppError('CORRUPT_FILE', 'Invalid ZIP central directory entry');
    }
    const flags = readU16(view, pos + 8);
    const compression = readU16(view, pos + 10);
    const compressedSize = readU32(view, pos + 20);
    const uncompressedSize = readU32(view, pos + 24);
    const nameLen = readU16(view, pos + 28);
    const extraLen = readU16(view, pos + 30);
    const commentLen = readU16(view, pos + 32);
    const localHeaderOffset = readU32(view, pos + 42);
    if (pos + 46 + nameLen > bytes.length) throw new AppError('CORRUPT_FILE', 'ZIP entry name out of bounds');
    const nameBytes = bytes.subarray(pos + 46, pos + 46 + nameLen);
    const name = new TextDecoder(flags & 0x800 ? 'utf-8' : 'latin1').decode(nameBytes);
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw new AppError('FILE_TOO_COMPLEX', 'ZIP64 entry');
    }
    entries.push({
      name,
      compression,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      encrypted: (flags & 0x1) !== 0,
    });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function locateEntryData(bytes: Uint8Array, entry: ZipEntry): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const off = entry.localHeaderOffset;
  if (off + 30 > bytes.length || readU32(view, off) !== 0x04034b50) {
    throw new AppError('CORRUPT_FILE', `Invalid local header for ${entry.name}`);
  }
  const nameLen = readU16(view, off + 26);
  const extraLen = readU16(view, off + 28);
  const start = off + 30 + nameLen + extraLen;
  const end = start + entry.compressedSize;
  if (end > bytes.length) throw new AppError('CORRUPT_FILE', `Entry data out of bounds: ${entry.name}`);
  return bytes.subarray(start, end);
}

interface SheetScanState {
  entryName: string;
  /** 前 16KB 文本（用于读取 <dimension>） */
  prefix: string;
  prefixFull: boolean;
  /** dimension 判定前积压的文本（≤ 16KB 左右），判定后一次性扫描 */
  pending: string;
  /** streaming <c 计数状态 */
  tail: string;
  countCTags: boolean;
  cCount: number;
  dimensionChecked: boolean;
  dimensionCells: number | null;
  dimensionReliable: boolean;
}

const DIMENSION_PREFIX_LIMIT = 16384;
const OVERLAP = 16;

function dimensionRefToCells(ref: string): number | null {
  const m = /^\s*\$?([A-Za-z]+)\$?(\d+)(?::\$?([A-Za-z]+)\$?(\d+))?\s*$/.exec(ref);
  if (!m) return null;
  const colToNum = (letters: string): number => {
    let n = 0;
    for (const ch of letters.toUpperCase()) {
      const code = ch.charCodeAt(0) - 64;
      if (code < 1 || code > 26) return 0;
      n = n * 26 + code;
    }
    return n;
  };
  const c1 = colToNum(m[1]);
  const r1 = Number(m[2]);
  const c2 = m[3] ? colToNum(m[3]) : c1;
  const r2 = m[4] ? Number(m[4]) : r1;
  if (!c1 || !c2 || !r1 || !r2) return null;
  const cols = Math.abs(c2 - c1) + 1;
  const rows = Math.abs(r2 - r1) + 1;
  return cols * rows;
}

function extractDimensionCells(prefix: string): number | null {
  const m = /<dimension\b[^>]*\bref\s*=\s*"([^"]*)"[^>]*>/i.exec(prefix);
  if (!m) return null;
  return dimensionRefToCells(m[1]);
}

function evaluateSheetScan(state: SheetScanState, declaredUncompressedSize: number): void {
  if (state.dimensionChecked) return;
  state.dimensionChecked = true;
  const dim = extractDimensionCells(state.prefix);
  state.dimensionCells = dim;
  if (dim === null || dim <= 0) {
    state.dimensionReliable = false;
    state.countCTags = true;
    return;
  }
  // 交叉校验：XML 字节数与 dimension 估算的单元格数明显不匹配时，放弃 dimension，改为流式计数 <c
  const tooSmallForCells = declaredUncompressedSize > 0 && declaredUncompressedSize < dim * MIN_XML_BYTES_PER_CELL;
  const tooLargeForCells = declaredUncompressedSize > dim * MAX_XML_BYTES_PER_CELL + 65536;
  state.dimensionReliable = !tooSmallForCells && !tooLargeForCells;
  state.countCTags = !state.dimensionReliable;
  if (state.dimensionReliable) {
    state.cCount = dim;
  }
}

function countCInText(state: SheetScanState, text: string, final: boolean): void {
  const buf = state.tail + text;
  const limit = final ? buf.length : Math.max(0, buf.length - OVERLAP);
  const re = /<c(?=[\s/>])/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(buf)) !== null) {
    if (match.index >= limit) break;
    state.cCount += 1;
  }
  state.tail = buf.slice(Math.max(0, buf.length - OVERLAP));
}

function scanDecompressedChunk(state: SheetScanState, text: string, final: boolean, declaredUncompressedSize: number): void {
  if (!state.dimensionChecked) {
    if (!state.prefixFull) {
      state.prefix += text;
      if (state.prefix.length >= DIMENSION_PREFIX_LIMIT) {
        state.prefix = state.prefix.slice(0, DIMENSION_PREFIX_LIMIT);
        state.prefixFull = true;
      }
    }
    state.pending += text;
    if (state.prefixFull || state.prefix.includes('<sheetData') || final) {
      evaluateSheetScan(state, declaredUncompressedSize);
      if (state.dimensionChecked) {
        const backlog = state.pending;
        state.pending = '';
        if (state.countCTags) countCInText(state, backlog, final);
      }
    }
    return;
  }
  if (!state.countCTags) return;
  countCInText(state, text, final);
}

interface StreamStats {
  actualBytes: number;
}

/**
 * 流式解压单个 ZIP 条目：逐块喂入 Inflate，只保留小块缓冲；
 * onChunk 返回 false 表示已达上限需要中止（不再继续喂数据）。
 */
function streamEntry(
  bytes: Uint8Array,
  entry: ZipEntry,
  stats: StreamStats,
  maxBytes: number,
  onChunk: (chunk: Uint8Array, final: boolean) => boolean,
): { aborted: boolean } {
  const data = locateEntryData(bytes, entry);
  let aborted = false;
  const account = (chunk: Uint8Array, final: boolean): boolean => {
    stats.actualBytes += chunk.length;
    if (stats.actualBytes > maxBytes) {
      aborted = true;
      return false;
    }
    const keepGoing = onChunk(chunk, final);
    if (!keepGoing) aborted = true;
    return !aborted;
  };

  if (entry.compression === 0) {
    // stored：直接按块喂入
    const CHUNK = 65536;
    for (let off = 0; off < data.length; off += CHUNK) {
      const end = Math.min(data.length, off + CHUNK);
      const final = end >= data.length;
      if (!account(data.subarray(off, end), final)) break;
    }
    if (data.length === 0 && !aborted) account(new Uint8Array(0), true);
    return { aborted };
  }
  if (entry.compression !== 8) {
    throw new AppError('CORRUPT_FILE', `Unsupported ZIP compression method ${entry.compression}`);
  }

  let pendingError: unknown = null;
  const inflater = new Inflate((chunk, final) => {
    if (aborted) return;
    try {
      if (!account(chunk, final)) {
        // 中止：后续 chunk 不再处理
        return;
      }
    } catch (err) {
      pendingError = err;
      aborted = true;
    }
  });
  const CHUNK = 65536;
  for (let off = 0; off < data.length && !aborted && pendingError === null; off += CHUNK) {
    const end = Math.min(data.length, off + CHUNK);
    const final = end >= data.length;
    try {
      inflater.push(data.subarray(off, end), final);
    } catch (err) {
      if (pendingError === null) pendingError = err;
      break;
    }
  }
  if (pendingError !== null) throw pendingError;
  return { aborted };
}

function guardZip(bytes: Uint8Array, limits: GuardLimits): GuardResult {
  const entries = parseZipCentralDirectory(bytes);
  for (const entry of entries) {
    if (entry.encrypted) throw new AppError('ENCRYPTED_FILE', `Encrypted ZIP entry: ${entry.name}`);
  }
  let declaredTotal = 0;
  for (const entry of entries) {
    declaredTotal += entry.uncompressedSize;
    if (declaredTotal > limits.maxDecompressedBytes) {
      throw new AppError('FILE_TOO_COMPLEX', `Declared decompressed bytes ${declaredTotal} exceeds limit`);
    }
  }

  const isSheetXml = (name: string): boolean => /^xl\/worksheets\/sheet[^/]*\.xml$/i.test(name);
  const stats: StreamStats = { actualBytes: 0 };
  let estimatedCells = 0;
  const decoder = new TextDecoder('utf-8');

  for (const entry of entries) {
    if (entry.name.endsWith('/')) continue;
    const sheetXml = isSheetXml(entry.name);
    let state: SheetScanState | null = null;
    if (sheetXml) {
      state = {
        entryName: entry.name,
        prefix: '',
        prefixFull: false,
        pending: '',
        tail: '',
        countCTags: false,
        cCount: 0,
        dimensionChecked: false,
        dimensionCells: null,
        dimensionReliable: false,
      };
    }
    const localState = state;
    const { aborted } = streamEntry(bytes, entry, stats, limits.maxDecompressedBytes, (chunk, final) => {
      if (!localState) return true;
      const text = decoder.decode(chunk, { stream: !final });
      scanDecompressedChunk(localState, text, final, entry.uncompressedSize);
      if (localState.dimensionChecked && localState.countCTags) {
        if (localState.cCount > limits.maxEstimatedCells) {
          return false;
        }
      }
      return true;
    });
    if (aborted) {
      if (localState && localState.dimensionChecked && localState.cCount > limits.maxEstimatedCells) {
        throw new AppError('FILE_TOO_COMPLEX', `Estimated cells exceed limit in ${entry.name}`);
      }
      throw new AppError('FILE_TOO_COMPLEX', `Decompressed bytes exceed limit at ${entry.name}`);
    }
    if (localState) {
      // 空工作表 XML 或未触发评估时补评估
      if (!localState.dimensionChecked) {
        evaluateSheetScan(localState, entry.uncompressedSize);
        if (localState.dimensionChecked && localState.countCTags && localState.pending) {
          const backlog = localState.pending;
          localState.pending = '';
          countCInText(localState, backlog, true);
        }
      } else if (localState.countCTags && localState.pending) {
        // 已判定但最后的文本尚未扫描（final 场景）
        const backlog = localState.pending;
        localState.pending = '';
        countCInText(localState, backlog, true);
      }
      if (localState.dimensionChecked && localState.cCount > limits.maxEstimatedCells) {
        throw new AppError('FILE_TOO_COMPLEX', `Estimated cells exceed limit in ${entry.name}`);
      }
      estimatedCells += localState.cCount;
      if (estimatedCells > limits.maxEstimatedCells) {
        throw new AppError('FILE_TOO_COMPLEX', `Estimated cells ${estimatedCells} exceeds limit`);
      }
    }
  }
  return {
    container: 'zip',
    encrypted: false,
    decompressedBytes: stats.actualBytes,
    estimatedCells,
  };
}

/* ------------------------------ OLE CFB（xls） ------------------------------ */

const OLE_SECTOR_FREE = 0xffffffff;
const OLE_SECTOR_END = 0xfffffffe;

interface CfbDirectoryEntry {
  name: string;
  objectType: number;
  streamSize: number;
}

function readCfbDirectory(bytes: Uint8Array): CfbDirectoryEntry[] {
  if (bytes.length < 512) throw new AppError('CORRUPT_FILE', 'OLE header too short');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sectorShift = readU16(view, 30);
  if (sectorShift !== 9 && sectorShift !== 12) throw new AppError('CORRUPT_FILE', 'Invalid OLE sector shift');
  const sectorSize = 1 << sectorShift;
  const firstDirSector = readU32(view, 48);
  const numFatSectors = readU32(view, 44);
  const firstDifatSector = readU32(view, 68);
  const numDifatSectors = readU32(view, 72);
  if (numFatSectors === 0 || numFatSectors > 4096) throw new AppError('CORRUPT_FILE', 'Invalid OLE FAT count');

  const sectorCount = Math.ceil((bytes.length - 512) / sectorSize);
  const sectorOffset = (sid: number): number => (sid + 1) * sectorSize;
  const readSector = (sid: number): Uint8Array => {
    const off = sectorOffset(sid);
    if (sid >= sectorCount || off + sectorSize > bytes.length + sectorSize || off >= bytes.length) {
      throw new AppError('CORRUPT_FILE', `OLE sector ${sid} out of bounds`);
    }
    return bytes.subarray(off, Math.min(bytes.length, off + sectorSize));
  };

  // 收集 FAT 扇区编号（DIFAT 头 109 项 + DIFAT 扇区链）
  const fatSectorIds: number[] = [];
  for (let i = 0; i < 109; i += 1) {
    const sid = readU32(view, 76 + i * 4);
    if (sid !== OLE_SECTOR_FREE) fatSectorIds.push(sid);
  }
  let difat = firstDifatSector;
  let difatGuard = 0;
  while (difat !== OLE_SECTOR_END && difat !== OLE_SECTOR_FREE && difatGuard < 16) {
    if (difatGuard >= numDifatSectors + 1) break;
    const sec = readSector(difat);
    const sview = new DataView(sec.buffer, sec.byteOffset, sec.byteLength);
    const entriesPerSector = sectorSize / 4 - 1;
    for (let i = 0; i < entriesPerSector; i += 1) {
      const sid = readU32(sview, i * 4);
      if (sid !== OLE_SECTOR_FREE) fatSectorIds.push(sid);
    }
    difat = readU32(sview, entriesPerSector * 4);
    difatGuard += 1;
  }
  if (fatSectorIds.length === 0) throw new AppError('CORRUPT_FILE', 'OLE FAT missing');

  // 构建 FAT 表
  const fat: number[] = [];
  for (const sid of fatSectorIds) {
    const sec = readSector(sid);
    const sview = new DataView(sec.buffer, sec.byteOffset, sec.byteLength);
    const count = Math.floor(sec.length / 4);
    for (let i = 0; i < count; i += 1) fat.push(readU32(sview, i * 4));
  }
  const maxSectors = sectorCount * 4; // 安全上限

  // 读取目录扇区链
  const dirChunks: Uint8Array[] = [];
  let dirSector = firstDirSector;
  let guard = 0;
  while (dirSector !== OLE_SECTOR_END && dirSector !== OLE_SECTOR_FREE) {
    if (dirSector >= sectorCount || guard > maxSectors) throw new AppError('CORRUPT_FILE', 'OLE directory chain broken');
    dirChunks.push(readSector(dirSector));
    const next = fat[dirSector];
    if (next === undefined) throw new AppError('CORRUPT_FILE', 'OLE FAT entry missing');
    dirSector = next;
    guard += 1;
  }
  if (dirChunks.length === 0) throw new AppError('CORRUPT_FILE', 'OLE directory empty');
  const dirData = new Uint8Array(dirChunks.length * sectorSize);
  dirChunks.forEach((chunk, i) => dirData.set(chunk, i * sectorSize));

  const entries: CfbDirectoryEntry[] = [];
  const nameDecoder = new TextDecoder('utf-16le');
  for (let off = 0; off + 128 <= dirData.length; off += 128) {
    const nameLen = new DataView(dirData.buffer, dirData.byteOffset + off, 128).getUint16(64, true);
    const objectType = dirData[off + 66];
    if (objectType === 0) continue;
    if (nameLen > 64 || nameLen < 2 || nameLen % 2 !== 0) {
      if (objectType !== 0) throw new AppError('CORRUPT_FILE', 'Invalid OLE directory name length');
      continue;
    }
    const name = nameDecoder.decode(dirData.subarray(off, off + nameLen - 2));
    const sizeView = new DataView(dirData.buffer, dirData.byteOffset + off, 128);
    const sizeLow = sizeView.getUint32(120, true);
    const sizeHigh = sizeView.getUint32(124, true);
    // v3 目录项仅使用低 32 位（高 32 位可能为垃圾值）；v4 才有 64 位流大小
    const streamSize = sectorShift === 12 ? sizeHigh * 4294967296 + sizeLow : sizeLow;
    entries.push({ name, objectType, streamSize });
  }
  return entries;
}

function guardOle(bytes: Uint8Array, limits: GuardLimits): GuardResult {
  const entries = readCfbDirectory(bytes);
  const names = entries.map((e) => e.name);
  if (names.some((n) => n === 'EncryptedPackage' || n === 'EncryptionInfo')) {
    throw new AppError('ENCRYPTED_FILE', 'OLE encrypted package markers found');
  }
  const workbook = entries.find((e) => e.objectType === 2 && (e.name === 'Workbook' || e.name === 'Book'));
  if (!workbook) {
    // 可能是加密的 OOXML/其他 OLE 容器，或损坏文件
    throw new AppError('CORRUPT_FILE', 'OLE Workbook/Book stream not found');
  }
  // 流大小不可能超过文件本身（P2-7 简化：不做 BIFF 扫描；单元格数依赖解析后兜底）
  if (workbook.streamSize > bytes.length) {
    throw new AppError('CORRUPT_FILE', 'OLE workbook stream larger than file');
  }
  if (workbook.streamSize > limits.maxDecompressedBytes) {
    throw new AppError('FILE_TOO_COMPLEX', 'OLE workbook stream exceeds limit');
  }
  return {
    container: 'ole',
    encrypted: false,
    decompressedBytes: workbook.streamSize,
  };
}

/** 解析前护栏入口：失败抛 AppError，且调用方保证此时尚未调用 XLSX.read */
export function guardWorkbook(bytes: ArrayBuffer | Uint8Array, limits: GuardLimits = DEFAULT_LIMITS): GuardResult {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.byteLength === 0) throw new AppError('CORRUPT_FILE', 'Empty file');
  const kind = sniffContainer(u8);
  if (kind === 'zip') return guardZip(u8, limits);
  if (kind === 'ole') return guardOle(u8, limits);
  throw new AppError('UNSUPPORTED_FILE_TYPE', 'Unknown file magic');
}
