import { zipSync } from 'fflate';
import * as XLSX from 'xlsx';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError, isRetryableErrorCode, serializeError } from '../../src/core/errors';
import { guardWorkbook, parseZipCentralDirectory } from '../../src/core/parse/guard';
import { loadWorkbook, parseWorkbook } from '../../src/core/parse/workbook';
import { runPipeline } from '../../src/core/pipeline/runPipeline';
import { loadFixture } from './testUtils';

vi.mock('xlsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('xlsx')>();
  return {
    ...actual,
    read: vi.fn((...args: Parameters<typeof actual.read>) => actual.read(...args)),
  };
});

const readSpy = XLSX.read as unknown as ReturnType<typeof vi.fn>;
const enc = new TextEncoder();
const BIG_LIMITS = { maxDecompressedBytes: 500 * 1024 * 1024, maxEstimatedCells: 6_000_000 };

afterEach(() => {
  readSpy.mockClear();
});

/** 构造仅含 worksheet XML 的最小 ZIP（用于护栏单元测试） */
function sparseSheetZip(rows: number, opts: { dimension?: string | null; farCol?: string; omitFarCell?: boolean } = {}): Uint8Array {
  const far = opts.farCol ?? 'XFD';
  const parts = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
  ];
  if (opts.dimension !== null) {
    const dim = opts.dimension ?? `A1:${far}${rows + 1}`;
    parts.push(`<dimension ref="${dim}"/>`);
  }
  parts.push('<sheetData>');
  parts.push(`<row r="1"><c r="A1" t="inlineStr"><is><t>区域</t></is></c><c r="${far}1" t="inlineStr"><is><t>远列</t></is></c></row>`);
  for (let i = 0; i < rows; i += 1) {
    const r = i + 2;
    const farCell = opts.omitFarCell ? '' : `<c r="${far}${r}"><v>${r}</v></c>`;
    parts.push(`<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>华东</t></is></c>${farCell}</row>`);
  }
  parts.push('</sheetData></worksheet>');
  return zipSync({ 'xl/worksheets/sheet1.xml': enc.encode(parts.join('')) }, { level: 6 });
}

function expectAppErrorCode(fn: () => unknown, code: string): AppError {
  try {
    fn();
  } catch (err) {
    expect(err, `expected AppError ${code}, got ${String(err)}`).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(code);
    return err as AppError;
  }
  throw new Error(`expected AppError ${code} but no error thrown`);
}

describe('BIGDATA-3：稀疏远列包围盒护栏（XLSX.read 前拦截）', () => {
  it('dimension A1:XFD6001（仅 A/XFD 非空）→ FILE_TOO_COMPLEX，且 XLSX.read 未被调用', () => {
    const bytes = sparseSheetZip(6000);
    expect(bytes.byteLength).toBeLessThan(250_000); // 小文件即可触发
    readSpy.mockClear();
    const err = expectAppErrorCode(() => guardWorkbook(bytes), 'FILE_TOO_COMPLEX');
    expect(err.detail ?? '').toMatch(/bounding box/i);
    expect(readSpy).not.toHaveBeenCalled();
  });

  it('loadWorkbook 对稀疏远列文件在解析前抛出 FILE_TOO_COMPLEX（不调用 XLSX.read）', () => {
    const bytes = sparseSheetZip(6000);
    readSpy.mockClear();
    expectAppErrorCode(() => parseWorkbook(bytes, { headerRow: 1 }, 'sparse.xlsx'), 'FILE_TOO_COMPLEX');
    expect(readSpy).not.toHaveBeenCalled();
  });

  it('<dimension> 缺失时按实际 <c r> 坐标统计包围盒并拦截', () => {
    const bytes = sparseSheetZip(6000, { dimension: null });
    expectAppErrorCode(() => guardWorkbook(bytes), 'FILE_TOO_COMPLEX');
  });

  it('dimension 低估（声明 A1 但实际单元格在 XFD 列）时由实际包围盒拦截', () => {
    const bytes = sparseSheetZip(6000, { dimension: 'A1' });
    expectAppErrorCode(() => guardWorkbook(bytes), 'FILE_TOO_COMPLEX');
  });

  it('包围盒阈值可配置，边界（等于阈值）通过、超过即拦截', () => {
    // 10 行数据 + 表头 = 11 行，2 列 → 实际包围盒 22（1-based maxCol=16384 若用 XFD 则巨大；此处用 B 列）
    const bytes = sparseSheetZip(10, { farCol: 'B', dimension: 'A1:B11' });
    expect(guardWorkbook(bytes, { ...BIG_LIMITS, maxBoundingCells: 22 }).boundingCells).toBe(22);
    expectAppErrorCode(
      () => guardWorkbook(bytes, { ...BIG_LIMITS, maxBoundingCells: 21 }),
      'FILE_TOO_COMPLEX',
    );
  });

  it('小规模稀疏远列（A1:XFD5）未超限可通过护栏，且 extractSheet 只对实际出现的列分配存储', () => {
    const wb = XLSX.utils.book_new();
    const ws: Record<string, unknown> = { '!ref': 'A1:XFD5' };
    ws['A1'] = { t: 's', v: '区域' };
    ws['XFD1'] = { t: 's', v: '远列' };
    for (let r = 2; r <= 5; r += 1) {
      ws[`A${r}`] = { t: 's', v: '华东' };
      ws[`XFD${r}`] = { t: 'n', v: r };
    }
    XLSX.utils.book_append_sheet(wb, ws as XLSX.WorkSheet, 'Sheet1');
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true }) as Buffer;
    const bytes = new Uint8Array(buffer);
    const guard = guardWorkbook(bytes);
    expect(guard.estimatedCells).toBeGreaterThanOrEqual(0);
    // 解析能完成且只有 2 个实际列；中间 16382 个无列名空列只按数量计数，不分配列存储
    const parsed = parseWorkbook(bytes, { headerRow: 1 }, 'sparse-small.xlsx');
    const sheet = parsed.sheets[0];
    expect(sheet.status).toBe('has_data');
    expect(sheet.dataRowCount).toBe(4);
    expect(sheet.columns.map((c) => c.name)).toEqual(['区域', '远列']);
    expect(sheet.columns[0].cells.kinds.length).toBe(4);
    expect(sheet.columns[1].cells.kinds.length).toBe(4);
    expect(sheet.skippedUnnamedEmptyCols).toBe(16384 - 2);
  });

  it('真实性能夹具量级不受包围盒阈值误杀（6M 上限；4.38M 通过）', () => {
    // 构造 dimension A1:J438001 的小 XML（dimension 可信场景模拟）：bbox = 10 × 438001 = 4,380,010 ≤ 6,000,000
    const rows = 438_000;
    const parts = [
      '<worksheet><dimension ref="A1:J438001"/><sheetData>',
      '<row r="1"><c r="A1"><v>1</v></c></row>',
      '</sheetData></worksheet>',
    ];
    void rows;
    const bytes = zipSync({ 'xl/worksheets/sheet1.xml': enc.encode(parts.join('')) }, { level: 6 });
    // XML 很小（dimension 被交叉校验视为不可信），但实际包围盒仅 1×1；dimension 包围盒 4.38M ≤6M，不误杀
    const res = guardWorkbook(bytes);
    expect(res.boundingCells).toBe(4_380_010);
    // 超过 6M 的包围盒（如 J600001 → 6,000,010）立即拦截
    const over = zipSync(
      { 'xl/worksheets/sheet1.xml': enc.encode('<worksheet><dimension ref="A1:J600001"/><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>') },
      { level: 6 },
    );
    expectAppErrorCode(() => guardWorkbook(over), 'FILE_TOO_COMPLEX');
  });
});

function cellsXml(count: number): string {
  let out = '';
  for (let i = 1; i <= count; i += 1) out += `<c r="A${i}"><v>${i}</v></c>`;
  return out;
}

/** 修改 ZIP 中央目录中指定条目声明的 uncompressedSize（用于构造伪造中央目录大小） */
function forgeCentralUncompressedSize(zipBytes: Uint8Array, namePredicate: (name: string) => boolean, size: number): Uint8Array {
  const copy = new Uint8Array(zipBytes);
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
  let eocd = -1;
  for (let i = copy.length - 22; i >= Math.max(0, copy.length - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('EOCD not found');
  const total = view.getUint16(eocd + 10, true);
  let pos = view.getUint32(eocd + 16, true);
  for (let i = 0; i < total; i += 1) {
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const name = new TextDecoder().decode(copy.subarray(pos + 46, pos + 46 + nameLen));
    if (namePredicate(name)) view.setUint32(pos + 24, size, true);
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return copy;
}

function twoSheetLowDimensionZip(cellsPerSheet: number): Uint8Array {
  const xml = `<worksheet><dimension ref="A1"/><sheetData>${cellsXml(cellsPerSheet)}</sheetData></worksheet>`;
  const zip = zipSync(
    {
      'xl/worksheets/sheet1.xml': enc.encode(xml),
      'xl/worksheets/sheet2.xml': enc.encode(xml),
    },
    { level: 6 },
  );
  // 伪造中央目录声明未压缩大小 = 100（不可信值），用于验证交叉校验/预算不依赖声明值
  return forgeCentralUncompressedSize(zip, (name) => name.startsWith('xl/worksheets/sheet'), 100);
}

/**
 * P3-3：合成含 BIFF8 FilePass（0x002F，XOR obfuscation）记录的 OLE/CFB .xls 夹具，
 * 用于验证旧版「打开密码」加密 .xls 的错误码映射（SheetJS 解析 FilePass 时抛 password-protected）。
 */
function synthEncryptedBiff8Xls(): Uint8Array {
  const SECTOR = 512;
  const buf = new Uint8Array(512 + 10 * SECTOR); // header + FAT + Dir + 8 stream sectors
  const view = new DataView(buf.buffer);
  [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].forEach((b, i) => buf.set([b], i));
  view.setUint16(24, 0x003e, true);
  view.setUint16(26, 3, true);
  view.setUint16(28, 0xfffe, true);
  view.setUint16(30, 9, true);
  view.setUint16(32, 6, true);
  view.setUint32(40, 0, true);
  view.setUint32(44, 1, true);
  view.setUint32(48, 1, true);
  view.setUint32(56, 4096, true);
  view.setUint32(60, 0xfffffffe, true);
  view.setUint32(64, 0, true);
  view.setUint32(68, 0xfffffffe, true);
  view.setUint32(72, 0, true);
  for (let i = 0; i < 109; i += 1) view.setUint32(76 + i * 4, i === 0 ? 0 : 0xffffffff, true);

  // FAT sector (sector 0 at offset 512): sector0=FAT, sector1=dir END, sectors 2..9 = Workbook stream chain
  const fatOff = 512;
  buf.fill(0xff, fatOff, fatOff + SECTOR);
  view.setUint32(fatOff, 0xfffffffd, true);
  view.setUint32(fatOff + 4, 0xfffffffe, true);
  for (let sid = 2; sid <= 9; sid += 1) {
    view.setUint32(fatOff + sid * 4, sid === 9 ? 0xfffffffe : sid + 1, true);
  }

  // Directory sector (sector 1 at offset 1024)
  const dirOff = 512 + SECTOR;
  const writeDirEntry = (off: number, name: string, type: number, startSector: number, size: number, child = 0xffffffff): void => {
    const nameBytes = Buffer.from(`${name}\0`, 'utf16le');
    buf.set(nameBytes, off);
    const dv = new DataView(buf.buffer, off, 128);
    dv.setUint16(64, nameBytes.length, true);
    buf[off + 66] = type;
    buf[off + 67] = 1; // color black
    dv.setUint32(68, 0xffffffff, true); // left sibling
    dv.setUint32(72, 0xffffffff, true); // right sibling
    dv.setUint32(76, child, true);
    dv.setUint32(116, startSector, true);
    dv.setUint32(120, size, true);
  };
  writeDirEntry(dirOff, 'Root Entry', 5, 0xfffffffe, 0, 1);
  writeDirEntry(dirOff + 128, 'Workbook', 2, 2, 4096);

  // Workbook stream (sectors 2..9 at offset 1536): BOF(BIFF8) + FilePass(0x002F, XOR) + EOF，余下补零
  const streamOff = 512 + 2 * SECTOR;
  let p = streamOff;
  const writeRecord = (recid: number, payload: number[]): void => {
    view.setUint16(p, recid, true);
    view.setUint16(p + 2, payload.length, true);
    payload.forEach((b, i) => buf.set([b], p + 4 + i));
    p += 4 + payload.length;
  };
  // BOF: biff=0x0600, dt=0x0005 (workbook globals), rupBuild, rupYear, bfh, sfo
  writeRecord(0x0809, [0x00, 0x06, 0x05, 0x00, 0x0d, 0x0b, 0xcc, 0x07, 0, 0, 0, 0, 0, 0, 0, 0]);
  // FilePass: Type=0 (XOR obfuscation) + key + verificationBytes
  writeRecord(0x002f, [0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  writeRecord(0x000a, []);
  return buf;
}

describe('P2-2：实测解压字节交叉校验与跨 Sheet 总预算', () => {
  it('两 Sheet 低估 dimension + 伪造中央目录大小：跨 Sheet 总量超限须抛 FILE_TOO_COMPLEX 且 XLSX.read 未调用', () => {
    const bytes = twoSheetLowDimensionZip(1000);
    readSpy.mockClear();
    const err = expectAppErrorCode(
      () => guardWorkbook(bytes, { maxDecompressedBytes: BIG_LIMITS.maxDecompressedBytes, maxEstimatedCells: 1500 }),
      'FILE_TOO_COMPLEX',
    );
    expect(err.detail ?? '').toMatch(/Estimated cells/);
    expect(readSpy).not.toHaveBeenCalled();

    // 通过 loadWorkbook（同阈值）在解析前拒绝，XLSX.read 零调用
    expectAppErrorCode(
      () => loadWorkbook(bytes, { maxDecompressedBytes: BIG_LIMITS.maxDecompressedBytes, maxEstimatedCells: 1500 }),
      'FILE_TOO_COMPLEX',
    );
    expect(readSpy).not.toHaveBeenCalled();
  });

  it('预算充足时两 Sheet 估算取 max(actualCellCount, dimensionCells)：每 Sheet 1000 而非伪造 dimension=1', () => {
    const bytes = twoSheetLowDimensionZip(1000);
    const res = guardWorkbook(bytes, {
      maxDecompressedBytes: BIG_LIMITS.maxDecompressedBytes,
      maxEstimatedCells: 2500,
      maxBoundingCells: 5000,
    });
    expect(res.estimatedCells).toBe(2000);
    expect(res.boundingCells).toBe(2000);
  });

  it('dimension 交叉校验使用条目实测解压字节而非中央目录声明值', () => {
    // dimension 覆盖 A1:A100（100 单元格），实际仅 10 个 <c>，XML 用空格填充至约 50KB：
    // 实测 ~50KB 在可信区间 → dimension 可信 → 估算 max(10, 100) = 100；
    // 中央目录伪造成 1,000,000（若按旧实现信任声明值会被判不可信 → 估算 10）。
    const xml = `<worksheet><dimension ref="A1:A100"/><sheetData>${cellsXml(10)}${' '.repeat(50_000)}</sheetData></worksheet>`;
    const raw = zipSync({ 'xl/worksheets/sheet1.xml': enc.encode(xml) }, { level: 6 });
    const forged = forgeCentralUncompressedSize(raw, (name) => name.endsWith('sheet1.xml'), 1_000_000);
    const res = guardWorkbook(forged, {
      maxDecompressedBytes: BIG_LIMITS.maxDecompressedBytes,
      maxEstimatedCells: 1_000,
    });
    expect(res.estimatedCells).toBe(100);
  });
});

describe('BIGDATA-4：损坏 deflate 压缩数据统一映射 CORRUPT_FILE（不可重试）', () => {
  function corruptSheetDeflate(source: Uint8Array): Uint8Array {
    const copy = new Uint8Array(source);
    const entries = parseZipCentralDirectory(copy);
    const target = entries.find((e) => e.name === 'xl/worksheets/sheet1.xml');
    if (!target) throw new Error('sheet entry not found');
    const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
    const off = target.localHeaderOffset;
    const nameLen = view.getUint16(off + 26, true);
    const extraLen = view.getUint16(off + 28, true);
    const dataStart = off + 30 + nameLen + extraLen;
    // 破坏 deflate 流首字节：BFINAL=1, BTYPE=3（保留块类型，非法）→ 底层必然抛出 invalid block type
    copy[dataStart] = 0xff;
    copy[dataStart + 1] = 0xff;
    return copy;
  }

  it('损坏 deflate 的 golden-g1.xlsx → CORRUPT_FILE AppError，且 XLSX.read 未被调用', () => {
    const good = new Uint8Array(loadFixture('golden-g1.xlsx'));
    const bad = corruptSheetDeflate(good);
    expect(bad.byteLength).toBe(good.byteLength);
    readSpy.mockClear();
    const err = expectAppErrorCode(() => guardWorkbook(bad), 'CORRUPT_FILE');
    expect(err.detail ?? '').toMatch(/invalid|block|decompress/i);
    expect(readSpy).not.toHaveBeenCalled();

    // 通过 loadWorkbook / parseWorkbook / pipeline 同样映射 CORRUPT_FILE，且不调用 XLSX.read
    expectAppErrorCode(() => parseWorkbook(bad, { headerRow: 1 }, 'bad.xlsx'), 'CORRUPT_FILE');
    expect(readSpy).not.toHaveBeenCalled();
  });

  it('错误序列化与可重试性：CORRUPT_FILE 不可重试、不保留 File', () => {
    const ser = serializeError(new AppError('CORRUPT_FILE'));
    expect(ser.code).toBe('CORRUPT_FILE');
    expect(ser.message).toContain('损坏');
    expect(isRetryableErrorCode('CORRUPT_FILE')).toBe(false);
  });

  it('runPipeline 对损坏 deflate 文件在 read 阶段抛出 CORRUPT_FILE（不产生 RESULT）', async () => {
    const bad = corruptSheetDeflate(new Uint8Array(loadFixture('golden-g1.xlsx')));
    const phases: string[] = [];
    await expect(
      runPipeline({
        bytes: bad,
        fileName: 'bad.xlsx',
        fileSize: bad.byteLength,
        headerRow: 1,
        arrayBufferMs: 0,
        emit: (p) => phases.push(`${p.phase}:${p.status}`),
        yieldToEventLoop: async () => {},
      }),
    ).rejects.toMatchObject({ code: 'CORRUPT_FILE' });
    expect(phases).toEqual(['read:start']);
  });

  it('多位点随机破坏：所有护栏异常均为 AppError（绝不泄露 fflate 原始 Error）', () => {
    const good = new Uint8Array(loadFixture('golden-g1.xlsx'));
    const entries = parseZipCentralDirectory(good);
    const target = entries.find((e) => e.name === 'xl/worksheets/sheet1.xml')!;
    const view = new DataView(good.buffer, good.byteOffset, good.byteLength);
    const off = target.localHeaderOffset;
    const dataStart = off + 30 + view.getUint16(off + 26, true) + view.getUint16(off + 28, true);
    const allowed = new Set(['CORRUPT_FILE', 'FILE_TOO_COMPLEX', 'ENCRYPTED_FILE', 'UNSUPPORTED_FILE_TYPE']);
    for (let k = 0; k < 40; k += 1) {
      const bad = new Uint8Array(good);
      const pos = dataStart + ((k * 37) % Math.max(1, target.compressedSize - 4));
      bad[pos] ^= 0xff;
      try {
        guardWorkbook(bad);
        // 若损坏未影响解压则允许通过（后续由 SheetJS/解析层处理）
      } catch (err) {
        expect(err, `offset ${pos}`).toBeInstanceOf(AppError);
        expect(allowed.has((err as AppError).code)).toBe(true);
      }
    }
  });
});

describe('P3-3：旧版 BIFF8 加密 .xls（FilePass）映射 ENCRYPTED_FILE', () => {
  it('OLE 含 FilePass 记录时 loadWorkbook 抛 ENCRYPTED_FILE（不当作可重试错误）', () => {
    const bytes = synthEncryptedBiff8Xls();
    const guard = guardWorkbook(bytes);
    expect(guard.container).toBe('ole');
    const err = expectAppErrorCode(() => loadWorkbook(bytes), 'ENCRYPTED_FILE');
    expect(err.message).toContain('已加密');
    expect(isRetryableErrorCode('ENCRYPTED_FILE')).toBe(false);
  });
});
