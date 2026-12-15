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
/**
 * 稀疏远列包围盒上限（BIGDATA-3）：
 * 每个 worksheet 的 `(maxCol × maxRow)` 必须不超过该值（与单元格预算同值 6,000,000）。
 * 即使稀疏表实际非空单元格很少（如仅 A 列与 XFD 列），按列×行预分配/稠密行数组的潜在内存
 * 也与包围盒成正比，因此必须在 XLSX.read 之前以 FILE_TOO_COMPLEX 拦截。
 */
export const MAX_BOUNDING_CELLS = 6_000_000;

/** 交叉校验系数：每个单元格的 XML 至少占用若干字节；超过合理上限则视为 dimension 不可信 */
const MIN_XML_BYTES_PER_CELL = 4;
const MAX_XML_BYTES_PER_CELL = 1024;

export interface GuardLimits {
  maxDecompressedBytes: number;
  maxEstimatedCells: number;
  /** 可选：worksheet 包围盒上限；默认 MAX_BOUNDING_CELLS */
  maxBoundingCells?: number;
}

export interface GuardResult {
  container: 'zip' | 'ole';
  encrypted: boolean;
  decompressedBytes?: number;
  estimatedCells?: number;
  /** 各 worksheet 包围盒（maxCol × maxRow）累计/最大值（用于诊断与测试） */
  boundingCells?: number;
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
  /** 流式扫描 <c r="..."> 标签的重叠尾缓冲 */
  tagTail: string;
  dimensionChecked: boolean;
  dimensionCells: number | null;
  dimensionBBox: number;
  dimensionReliable: boolean;
  /** 实际扫描到的 <c> 标签总数（用于维度不可信时估算） */
  actualCellCount: number;
  actualMaxCol: number;
  actualMaxRow: number;
}

const DIMENSION_PREFIX_LIMIT = 16384;
const TAG_SCAN_OVERLAP = 256;

interface DimensionInfo {
  /** dimension 引用覆盖的矩形单元格数（保留旧 estimatedCells 语义） */
  cells: number;
  maxCol: number;
  maxRow: number;
}

function colLettersToNumber(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) {
    const code = ch.charCodeAt(0) - 64;
    if (code < 1 || code > 26) return 0;
    n = n * 26 + code;
  }
  return n;
}

function parseDimensionRef(ref: string): DimensionInfo | null {
  const m = /^\s*\$?([A-Za-z]+)\$?(\d+)(?::\$?([A-Za-z]+)\$?(\d+))?\s*$/.exec(ref);
  if (!m) return null;
  const c1 = colLettersToNumber(m[1]);
  const r1 = Number(m[2]);
  const c2 = m[3] ? colLettersToNumber(m[3]) : c1;
  const r2 = m[4] ? Number(m[4]) : r1;
  if (!c1 || !c2 || !r1 || !r2) return null;
  const maxCol = Math.max(c1, c2);
  const maxRow = Math.max(r1, r2);
  const cols = Math.abs(c2 - c1) + 1;
  const rows = Math.abs(r2 - r1) + 1;
  return { cells: cols * rows, maxCol, maxRow };
}

function extractDimensionInfo(prefix: string): DimensionInfo | null {
  const m = /<dimension\b[^>]*\bref\s*=\s*"([^"]*)"[^>]*>/i.exec(prefix);
  if (!m) return null;
  return parseDimensionRef(m[1]);
}

/**
 * dimension 解析与包围盒检查：BIGDATA-3 / P2-2 修复要点——
 * 1) 无论 XML 体积大小，dimension 声明的包围盒（maxCol × maxRow）超限立即拒绝（稀疏表不能靠“XML 很小”绕过）；
 * 2) dimension 是否可信**不在此处决定**：交叉校验改在条目结束时用**实测解压字节**（finalizeSheetScan）判定，
 *    不信任可由文件构造者伪造的 ZIP 中央目录 uncompressedSize。
 * 注意：实际包围盒由 scanCellTags 持续跟踪，不依赖是否信任 dimension。
 */
function evaluateSheetScan(state: SheetScanState, maxBoundingCells: number): void {
  if (state.dimensionChecked) return;
  state.dimensionChecked = true;
  const dim = extractDimensionInfo(state.prefix);
  if (!dim || dim.cells <= 0) {
    state.dimensionCells = null;
    state.dimensionBBox = 0;
    state.dimensionReliable = false;
    return;
  }
  state.dimensionCells = dim.cells;
  state.dimensionBBox = dim.maxCol * dim.maxRow;
  if (state.dimensionBBox > maxBoundingCells) {
    throw new AppError(
      'FILE_TOO_COMPLEX',
      `Worksheet bounding box ${state.dimensionBBox} (${dim.maxCol}×${dim.maxRow}) exceeds limit ${maxBoundingCells}`,
    );
  }
  state.dimensionReliable = false;
}

/**
 * P2-2：条目流式解压结束后，用**条目实测解压字节数**（actualUncompressedBytes）与 dimension 单元格数交叉校验，
 * 决定是否信任 dimension（declaredUncompressedSize 仅来自中央目录，不再参与判定）。
 */
function finalizeDimensionReliability(state: SheetScanState, actualUncompressedBytes: number): void {
  if (state.dimensionCells === null) {
    state.dimensionReliable = false;
    return;
  }
  const tooSmallForCells =
    actualUncompressedBytes > 0 && actualUncompressedBytes < state.dimensionCells * MIN_XML_BYTES_PER_CELL;
  const tooLargeForCells = actualUncompressedBytes > state.dimensionCells * MAX_XML_BYTES_PER_CELL + 65536;
  state.dimensionReliable = !tooSmallForCells && !tooLargeForCells;
}

/**
 * 流式扫描 worksheet XML 中的 <c> 起始标签：累计实际单元格数并解析 r="A1" 坐标跟踪
 * 实际包围盒（maxCol/maxRow）。达到单元格上限或包围盒上限立即抛出 FILE_TOO_COMPLEX。
 */
function scanCellTags(
  state: SheetScanState,
  text: string,
  final: boolean,
  limits: GuardLimits,
  maxBoundingCells: number,
  completedEstimatedCells: number,
): void {
  const buf = state.tagTail + text;
  const limit = final ? buf.length : Math.max(0, buf.length - TAG_SCAN_OVERLAP);
  const re = /<c(?=[\s/>])([^>]*)>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(buf)) !== null) {
    if (match.index >= limit) break;
    state.actualCellCount += 1;
    const rm = /\br\s*=\s*["']([A-Za-z]+)(\d+)["']/.exec(match[1]);
    if (rm) {
      const col = colLettersToNumber(rm[1]);
      const row = Number(rm[2]);
      if (col > state.actualMaxCol) state.actualMaxCol = col;
      if (row > state.actualMaxRow) state.actualMaxRow = row;
    }
  }
  state.tagTail = buf.slice(Math.max(0, buf.length - TAG_SCAN_OVERLAP));
  // P2-2：跨 Sheet 强制执行总单元格预算并在扫描过程中尽早中止（actualCellCount 是最终估算的严格下界）
  const runningTotal = completedEstimatedCells + state.actualCellCount;
  if (runningTotal > limits.maxEstimatedCells) {
    throw new AppError(
      'FILE_TOO_COMPLEX',
      `Estimated cells ${runningTotal} exceeds limit ${limits.maxEstimatedCells} in ${state.entryName}`,
    );
  }
  const actualBBox = state.actualMaxCol * state.actualMaxRow;
  if (actualBBox > maxBoundingCells) {
    throw new AppError(
      'FILE_TOO_COMPLEX',
      `Worksheet bounding box ${actualBBox} (${state.actualMaxCol}×${state.actualMaxRow}) exceeds limit ${maxBoundingCells} in ${state.entryName}`,
    );
  }
}

function scanDecompressedChunk(
  state: SheetScanState,
  text: string,
  final: boolean,
  limits: GuardLimits,
  maxBoundingCells: number,
  completedEstimatedCells: number,
): void {
  if (!state.dimensionChecked) {
    if (!state.prefixFull) {
      state.prefix += text;
      if (state.prefix.length >= DIMENSION_PREFIX_LIMIT) {
        state.prefix = state.prefix.slice(0, DIMENSION_PREFIX_LIMIT);
        state.prefixFull = true;
      }
    }
    if (state.prefixFull || state.prefix.includes('<sheetData') || final) {
      evaluateSheetScan(state, maxBoundingCells);
    }
  }
  scanCellTags(state, text, final, limits, maxBoundingCells, completedEstimatedCells);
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
  const maxBoundingCells = limits.maxBoundingCells ?? MAX_BOUNDING_CELLS;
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
  let boundingCells = 0;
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
        tagTail: '',
        dimensionChecked: false,
        dimensionCells: null,
        dimensionBBox: 0,
        dimensionReliable: false,
        actualCellCount: 0,
        actualMaxCol: 0,
        actualMaxRow: 0,
      };
    }
    const localState = state;
    const bytesBefore = stats.actualBytes;
    const { aborted } = streamEntry(bytes, entry, stats, limits.maxDecompressedBytes, (chunk, final) => {
      if (!localState) return true;
      const text = decoder.decode(chunk, { stream: !final });
      scanDecompressedChunk(localState, text, final, limits, maxBoundingCells, estimatedCells);
      return true;
    });
    if (aborted) {
      throw new AppError('FILE_TOO_COMPLEX', `Decompressed bytes exceed limit at ${entry.name}`);
    }
    const entryActualBytes = stats.actualBytes - bytesBefore;
    if (localState) {
      // 空工作表 XML 或未触发评估时补评估
      if (!localState.dimensionChecked) {
        evaluateSheetScan(localState, maxBoundingCells);
      }
      // P2-2：用该条目实测解压字节（而非中央目录声明值）做 dimension 交叉校验
      finalizeDimensionReliability(localState, entryActualBytes);
      const actualBBox = localState.actualMaxCol * localState.actualMaxRow;
      const sheetBounding = Math.max(localState.dimensionBBox, actualBBox);
      if (sheetBounding > maxBoundingCells) {
        throw new AppError('FILE_TOO_COMPLEX', `Worksheet bounding box ${sheetBounding} exceeds limit in ${entry.name}`);
      }
      boundingCells += sheetBounding;
      // P2-2：Sheet 估算取 max(实际 <c> 计数,可信 dimension 单元格数)，跨 Sheet 累加后执行总预算
      const sheetEstimated = Math.max(
        localState.actualCellCount,
        localState.dimensionReliable && localState.dimensionCells !== null ? localState.dimensionCells : 0,
      );
      if (sheetEstimated > limits.maxEstimatedCells || estimatedCells + sheetEstimated > limits.maxEstimatedCells) {
        throw new AppError(
          'FILE_TOO_COMPLEX',
          `Estimated cells ${estimatedCells + sheetEstimated} exceeds limit ${limits.maxEstimatedCells} in ${entry.name}`,
        );
      }
      estimatedCells += sheetEstimated;
    }
  }
  return {
    container: 'zip',
    encrypted: false,
    decompressedBytes: stats.actualBytes,
    estimatedCells,
    boundingCells,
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

/**
 * 解析前护栏入口：失败统一抛 AppError，且调用方保证此时尚未调用 XLSX.read。
 * BIGDATA-4：fflate 等底层解压库在压缩数据损坏时抛出的原始 Error（invalid distance / invalid
 * length/literal / unexpected EOF / invalid block type 等）统一包装为不可重试的 CORRUPT_FILE；
 * 已分类的 AppError（FILE_TOO_COMPLEX / ENCRYPTED_FILE / UNSUPPORTED_FILE_TYPE 等）保持原样。
 */
export function guardWorkbook(bytes: ArrayBuffer | Uint8Array, limits: GuardLimits = DEFAULT_LIMITS): GuardResult {
  try {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (u8.byteLength === 0) throw new AppError('CORRUPT_FILE', 'Empty file');
    const kind = sniffContainer(u8);
    if (kind === 'zip') return guardZip(u8, limits);
    if (kind === 'ole') return guardOle(u8, limits);
    throw new AppError('UNSUPPORTED_FILE_TYPE', 'Unknown file magic');
  } catch (err) {
    if (err instanceof AppError) throw err;
    const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    throw new AppError('CORRUPT_FILE', `Guard decompression/structure error: ${detail}`);
  }
}
