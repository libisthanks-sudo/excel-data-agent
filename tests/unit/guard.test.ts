import { zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';

// ESM 命名空间不可 spy：通过模块 mock 记录 SheetJS read 调用次数（断言护栏先于 XLSX.read）
vi.mock('xlsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('xlsx')>();
  return {
    ...actual,
    read: vi.fn((...args: Parameters<typeof actual.read>) => actual.read(...args)),
  };
});
import * as XLSX from 'xlsx';
import { AppError } from '../../src/core/errors';
import { guardWorkbook } from '../../src/core/parse/guard';
import { loadWorkbook } from '../../src/core/parse/workbook';
import { loadFixture } from './testUtils';

const enc = new TextEncoder();
const BIG_LIMITS = { maxDecompressedBytes: 500 * 1024 * 1024, maxEstimatedCells: 6_000_000 };

function makeZipXml(sheetXml: string): Uint8Array {
  return zipSync({ 'xl/worksheets/sheet1.xml': enc.encode(sheetXml) }, { level: 6 });
}

function expectAppError(fn: () => unknown, code: string) {
  try {
    fn();
    throw new Error('expected AppError');
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(code);
  }
}

function cellsXml(count: number): string {
  let out = '';
  for (let i = 1; i <= count; i += 1) out += `<c r="A${i}"><v>${i}</v></c>`;
  return out;
}

const readSpy = XLSX.read as unknown as ReturnType<typeof vi.fn>;

afterEach(() => {
  readSpy.mockClear();
});

describe('解析前护栏 guardWorkbook（ADR-005）', () => {
  it('合法 xlsx 通过：容器 zip、estimatedCells 来自 <dimension>、actual 解压字节 >0', () => {
    const bytes = new Uint8Array(loadFixture('golden-g1.xlsx'));
    const result = guardWorkbook(bytes);
    expect(result.container).toBe('zip');
    expect(result.encrypted).toBe(false);
    // G1: 11 行 × 5 列（dimension A1:E11）
    expect(result.estimatedCells).toBe(55);
    expect(result.decompressedBytes).toBeGreaterThan(0);
  });

  it('解压总体积超限 → FILE_TOO_COMPLEX（声明与实际二者均拦截）', () => {
    const bytes = new Uint8Array(loadFixture('golden-g1.xlsx'));
    expectAppError(() => guardWorkbook(bytes, { maxDecompressedBytes: 100, maxEstimatedCells: 1_000_000 }), 'FILE_TOO_COMPLEX');
  });

  it('估算单元格超限 → FILE_TOO_COMPLEX', () => {
    const bytes = new Uint8Array(loadFixture('golden-g1.xlsx'));
    expectAppError(() => guardWorkbook(bytes, { maxDecompressedBytes: BIG_LIMITS.maxDecompressedBytes, maxEstimatedCells: 10 }), 'FILE_TOO_COMPLEX');
  });

  it('等于单元格阈值通过（边界）', () => {
    const xlsx = makeZipXml('<worksheet><dimension ref="A1:C1"/><sheetData><c r="A1"/><c r="B1"/><c r="C1"/></sheetData></worksheet>');
    const pass = guardWorkbook(xlsx, { maxDecompressedBytes: BIG_LIMITS.maxDecompressedBytes, maxEstimatedCells: 3 });
    expect(pass.estimatedCells).toBe(3);
    expectAppError(() => guardWorkbook(xlsx, { maxDecompressedBytes: BIG_LIMITS.maxDecompressedBytes, maxEstimatedCells: 2 }), 'FILE_TOO_COMPLEX');
  });

  it('<dimension> 缺失时流式计数 <c 标签；超限提前中止', () => {
    const xmlNoDim = `<worksheet><sheetData>${cellsXml(100)}</sheetData></worksheet>`;
    const xlsx = makeZipXml(xmlNoDim);
    const ok = guardWorkbook(xlsx, { maxDecompressedBytes: BIG_LIMITS.maxDecompressedBytes, maxEstimatedCells: 100 });
    expect(ok.estimatedCells).toBe(100);
    expectAppError(() => guardWorkbook(xlsx, { maxDecompressedBytes: BIG_LIMITS.maxDecompressedBytes, maxEstimatedCells: 50 }), 'FILE_TOO_COMPLEX');
  });

  it('<c 计数不把 <cols>/<col> 误计为单元格', () => {
    const xmlNoDim = `<worksheet><cols><col min="1" max="3" width="10"/></cols><sheetData>${cellsXml(5)}</sheetData></worksheet>`;
    const xlsx = makeZipXml(xmlNoDim);
    const ok = guardWorkbook(xlsx, { maxDecompressedBytes: BIG_LIMITS.maxDecompressedBytes, maxEstimatedCells: 5 });
    expect(ok.estimatedCells).toBe(5);
  });

  it('dimension 明显夸大（XML 体积过小）→ 回退流式 <c 计数', () => {
    const xml = `<worksheet><dimension ref="A1:Z1000"/><sheetData>${cellsXml(5)}</sheetData></worksheet>`;
    const xlsx = makeZipXml(xml);
    // 若轻信 dimension 会是 26000 > 100；回退实际 5 个单元格应通过
    const ok = guardWorkbook(xlsx, { maxDecompressedBytes: BIG_LIMITS.maxDecompressedBytes, maxEstimatedCells: 100 });
    expect(ok.estimatedCells).toBe(5);
  });

  it('dimension 明显低估（XML 远大于 dimension 可容纳）→ 回退流式 <c 计数并拦截', () => {
    const padding = ' '.repeat(70_000);
    const xml = `<worksheet><dimension ref="A1"/><sheetData>${cellsXml(100)}${padding}</sheetData></worksheet>`;
    const xlsx = makeZipXml(xml);
    // 交叉校验：70KB XML 远大于 1 个单元格的合理上限 → 回退计 100 个 <c>
    expectAppError(() => guardWorkbook(xlsx, { maxDecompressedBytes: BIG_LIMITS.maxDecompressedBytes, maxEstimatedCells: 50 }), 'FILE_TOO_COMPLEX');
    const ok = guardWorkbook(xlsx, { maxDecompressedBytes: BIG_LIMITS.maxDecompressedBytes, maxEstimatedCells: 200 });
    expect(ok.estimatedCells).toBe(100);
  });

  it('实际解压字节上限（不依赖中央目录声明）', () => {
    // 高压缩比 XML：压缩后很小，实际解压后很大
    const xml = `<worksheet><dimension ref="A1"/>${' '.repeat(2_000_000)}</worksheet>`;
    const xlsx = makeZipXml(xml);
    expect(xlsx.byteLength).toBeLessThan(20_000);
    expectAppError(() => guardWorkbook(xlsx, { maxDecompressedBytes: 100_000, maxEstimatedCells: 1_000_000 }), 'FILE_TOO_COMPLEX');
  });

  it('无 workbook 结构的普通 ZIP → 交由 SheetJS 判定为 CORRUPT_FILE', () => {
    const xlsx = zipSync({ 'foo.txt': enc.encode('bar') });
    const guard = guardWorkbook(xlsx);
    expect(guard.container).toBe('zip');
    expectAppError(() => loadWorkbook(xlsx), 'CORRUPT_FILE');
  });

  it('损坏 ZIP（仅有 PK 魔数）→ CORRUPT_FILE；未知魔数 → UNSUPPORTED_FILE_TYPE', () => {
    expectAppError(() => guardWorkbook(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])), 'CORRUPT_FILE');
    expectAppError(() => guardWorkbook(enc.encode('hello world')), 'UNSUPPORTED_FILE_TYPE');
    expectAppError(() => guardWorkbook(new Uint8Array(0)), 'CORRUPT_FILE');
  });

  it('加密 OLE 容器标记 → ENCRYPTED_FILE', () => {
    const bytes = new Uint8Array(loadFixture('ac7-encrypted.xlsx'));
    expectAppError(() => guardWorkbook(bytes), 'ENCRYPTED_FILE');
  });

  it('合法 .xls（OLE CFB）通过；损坏 OLE → CORRUPT_FILE', () => {
    const xls = new Uint8Array(loadFixture('sample-biff8.xls'));
    const res = guardWorkbook(xls);
    expect(res.container).toBe('ole');
    expect(res.encrypted).toBe(false);
    expect(res.decompressedBytes).toBeGreaterThan(0);

    const corrupt = new Uint8Array(600);
    [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].forEach((b, i) => corrupt.set([b], i));
    expectAppError(() => guardWorkbook(corrupt), 'CORRUPT_FILE');
  });

  it('护栏超限时断言 XLSX.read 未被调用（loadWorkbook 默认阈值 spy）', () => {
    readSpy.mockClear();
    // dimension 声明 6,000,010 单元格；XML 填充至 30MB 使交叉校验信任 dimension
    const sheetXml = `<worksheet><dimension ref="A1:J600001"/><sheetData>${' '.repeat(30_000_000)}</sheetData></worksheet>`;
    const bomb = makeZipXml(sheetXml);
    expect(bomb.byteLength).toBeLessThan(200_000); // 高压缩比
    let code: string | null = null;
    try {
      loadWorkbook(bomb);
    } catch (err) {
      code = err instanceof AppError ? err.code : 'UNKNOWN';
    }
    expect(code).toBe('FILE_TOO_COMPLEX');
    expect(readSpy).not.toHaveBeenCalled();
  });

  it('空工作簿映射 EMPTY_WORKBOOK', () => {
    readSpy.mockClear();
    expectAppError(() => loadWorkbook(new Uint8Array(loadFixture('ac8-empty-workbook.xlsx'))), 'EMPTY_WORKBOOK');
    expect(readSpy).toHaveBeenCalled();
  });
});
