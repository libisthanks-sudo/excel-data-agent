import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';
import { AppError } from '../../src/core/errors';
import { extractSheet } from '../../src/core/parse/sheet';
import { parseWorkbook } from '../../src/core/parse/workbook';
import { analyzeAoa, analyzeFixture, loadFixture } from './testUtils';

describe('parse/sheet：表头、扫描范围、空行、表头异常与合并表头', () => {
  it('AC16 方案 B：扫描范围内无列名空列计入 skipped；命名空列计列并标空列；最右格式空尾列忽略', () => {
    const sheet = analyzeFixture('ac16-empty-cols.xlsx')[0];
    expect(sheet.status).toBe('has_data');
    expect(sheet.dataRowCount).toBe(4);
    expect(sheet.skippedUnnamedEmptyCols).toBe(1);
    expect(sheet.columns.map((c) => c.name)).toEqual(['区域', '品类', '销售额', '备注']);
    expect(sheet.columns.map((c) => c.type)).toEqual(['text', 'text', 'numeric', 'empty']);
    const remark = sheet.columns[3];
    expect(remark.isNamedEmpty).toBe(true);
    expect(remark.nonEmptyCount).toBe(0);
    expect(remark.missingRate).toEqual({ numerator: 4, denominator: 4 });
    expect(sheet.warnings.map((w) => w.code)).toEqual(['EMPTY_COLUMN']);
    // 命名空列不进入洞察 3a（虽缺失率 100%）
    expect(sheet.insights.map((i) => i.kind)).toEqual(['best_group', 'overall_scale', 'secondary_group']);
    expect(sheet.insights.map((i) => i.text)).toEqual([
      '[Sheet1] 区域：按销售额合计最高的是「华东」，销售额合计 500.00，占全部销售额合计的 50.0% —— 区域分组对比',
      '[Sheet1] 销售额：整体合计 1,000.00，均值 250.00，参与统计 4 行 —— 整体规模',
      '[Sheet1] 品类：按销售额合计最高的是「家居」，销售额合计 600.00，占全部销售额合计的 60.0% —— 品类分组对比',
    ]);
  });

  it('跳过数据区空行并计数；末尾空行不计；headerRow 超出最大行 → no_data', () => {
    const rows = [
      ['区域', '销售额'],
      ['华东', 10],
      [null, null],
      ['华北', 20],
      [null, null],
    ];
    const sheet = analyzeAoa(rows);
    expect(sheet.dataRowCount).toBe(2);
    expect(sheet.skippedEmptyRows).toBe(1);
    const beyond = analyzeAoa(rows, 6);
    expect(beyond.status).toBe('no_data');
    expect(beyond.dataRowCount).toBe(0);
    expect(beyond.columns).toEqual([]);
    expect(beyond.warnings).toEqual([]);
    expect(beyond.insights).toEqual([]);
    expect(beyond.insightStatus).toBe('no_data');
    expect(beyond.metric).toBeNull();
    expect(beyond.dimensions).toEqual({ candidates: [], d1: null, d2: null, reason: 'none' });
  });

  it('表头异常条件 1：单格标题行；指定第 2 行为表头后警示消失且统计正确', () => {
    const rows = [
      ['2024年区域销售报表'],
      ['区域', '销售额'],
      ['华东', 10],
      ['华北', 20],
      ['华南', 30],
      ['华东', 40],
    ];
    const first = analyzeAoa(rows, 1);
    const warning = first.warnings.find((w) => w.code === 'HEADER_ANOMALY');
    expect(warning).toBeDefined();
    expect(warning?.meta?.conditions).toContain('1');
    expect(warning?.message).toContain('疑似表头识别异常');
    const second = analyzeAoa(rows, 2);
    expect(second.warnings.some((w) => w.code === 'HEADER_ANOMALY')).toBe(false);
    expect(second.columns.map((c) => c.name)).toEqual(['区域', '销售额']);
    expect(second.insights[0].text).toBe(
      '[Sheet1] 区域：按销售额合计最高的是「华东」，销售额合计 50.00，占全部销售额合计的 50.0% —— 区域分组对比',
    );
  });

  it('表头异常条件 2：首行数值占比 ≥50%（恰好 50% 命中）', () => {
    const exact = analyzeAoa([
      ['文字', 2024],
      ['华东', 100],
    ]);
    expect(exact.warnings.find((w) => w.code === 'HEADER_ANOMALY')?.meta?.conditions).toBe('2');
    const below = analyzeAoa([
      ['甲', '乙', 2024],
      ['华东', '数码', 100],
    ]);
    expect(below.warnings.some((w) => w.code === 'HEADER_ANOMALY')).toBe(false);
  });

  it('表头异常条件 3：首行非空数 ≤ 第 2 行 50%（恰好 50% 命中）', () => {
    const rows = [
      ['说明', '以下为2024年销售数据'],
      ['区域', '品类', '销售额', '备注'],
      ['华东', '数码', 100, 'A'],
      ['华北', '家居', 200, 'B'],
    ];
    const first = analyzeAoa(rows, 1);
    expect(first.warnings.find((w) => w.code === 'HEADER_ANOMALY')?.meta?.conditions).toBe('3');
    const second = analyzeAoa(rows, 2);
    expect(second.warnings.some((w) => w.code === 'HEADER_ANOMALY')).toBe(false);
    expect(second.columns.map((c) => c.name)).toEqual(['区域', '品类', '销售额', '备注']);
  });

  it('多级合并表头：跨行合并触发警示；单行横向合并不触发', () => {
    const merged = analyzeFixture('merged-header.xlsx')[0];
    expect(merged.warnings.some((w) => w.code === 'MERGED_HEADER_UNSUPPORTED')).toBe(true);
    const horizontal = analyzeAoa(
      [
        ['区域', '销售额'],
        ['华东', 10],
        ['华北', 20],
      ],
      1,
      'Sheet1',
      (ws) => {
        ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }];
      },
    );
    expect(horizontal.warnings.some((w) => w.code === 'MERGED_HEADER_UNSUPPORTED')).toBe(false);
  });

  it('无列名但有数据 → 占位列名 `列{字母}` + PLACEHOLDER_COLUMN 警示', () => {
    const sheet = analyzeAoa([
      ['区域', null],
      ['华东', 100],
      ['华北', 200],
      ['华东', 300],
      ['华南', 400],
    ]);
    expect(sheet.columns.map((c) => c.name)).toEqual(['区域', '列B']);
    const warning = sheet.warnings.find((w) => w.code === 'PLACEHOLDER_COLUMN');
    expect(warning?.message).toContain('列B');
  });

  it('P2-1 前导 + 数值文本：解析为规范数值并正确计入统计，不崩溃', () => {
    const sheet = analyzeAoa([
      ['区域', '销售额'],
      ['华东', '+5'],
      ['华东', '+1,234.50'],
      ['华北', 10],
      ['华南', 20],
    ]);
    const sales = sheet.columns.find((c) => c.name === '销售额')!;
    expect(sales.type).toBe('numeric');
    expect(sales.numeric).toEqual({
      sum: '1269.5',
      mean: '317.375',
      min: '5',
      max: '1234.5',
      participatingRows: 4,
      nonNumericCount: 0,
      nonNumericExamples: [],
    });
    expect(sheet.warnings.some((w) => w.code === 'MIXED_NON_NUMERIC')).toBe(false);
    expect(sheet.insights[0].text).toBe(
      '[Sheet1] 区域：按销售额合计最高的是「华东」，销售额合计 1,239.50，占全部销售额合计的 97.6% —— 区域分组对比',
    );
    expect(sheet.insights[1].text).toBe('[Sheet1] 销售额：整体合计 1,269.50，均值 317.38，参与统计 4 行 —— 整体规模');
  });

  it('缺失率 >30% 警示（严格大于）；命名空列不重复触发', () => {
    const rows = [
      ['区域', '销售额', '空列'],
      ['华东', 10, null],
      [null, 20, null],
      [null, 30, null],
      ['华北', 40, null],
    ];
    const sheet = analyzeAoa(rows);
    const missingWarnings = sheet.warnings.filter((w) => w.code === 'MISSING_RATE_HIGH');
    expect(missingWarnings.map((w) => w.columnIndex)).toEqual([0]);
    expect(missingWarnings[0].message).toContain('50.0%');
    expect(sheet.warnings.find((w) => w.code === 'EMPTY_COLUMN')?.columnIndex).toBe(2);
  });

  it('日期格式数值单元格识别为 date 列；日期与数值列独立', () => {
    const sheet = analyzeFixture('date-serial.xlsx')[0];
    expect(sheet.columns.map((c) => [c.name, c.type])).toEqual([
      ['日期', 'date'],
      ['数值', 'numeric'],
    ]);
    expect(sheet.columns[0].numeric).toBeNull();
    expect(sheet.columns[0].topValues).toBeNull();
  });

  it('非 dense 工作表（aoa_to_sheet）亦可提取；多级表头窗口覆盖当前表头行', () => {
    const rows = [['区域', '销售额'], ['华东', 1], ['华北', 2]];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    const raw = extractSheet(ws, { sheetIndex: 0, name: 'S', headerRow: 1 });
    expect(raw.columns.map((c) => c.name)).toEqual(['区域', '销售额']);
    expect(raw.actualCellCount).toBe(6);
  });
});

describe('解析错误映射与 .xls / 多 Sheet', () => {
  const expectCode = (fn: () => unknown, code: string) => {
    try {
      fn();
      throw new Error('should throw');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe(code);
    }
  };

  it('AC7 错误码：非 Excel / 损坏 / 0 字节 / 加密', () => {
    expectCode(() => parseWorkbook(loadFixture('ac7-not-excel.txt'), { headerRow: 1 }), 'UNSUPPORTED_FILE_TYPE');
    expectCode(() => parseWorkbook(loadFixture('ac7-corrupt.xlsx'), { headerRow: 1 }), 'CORRUPT_FILE');
    expectCode(() => parseWorkbook(loadFixture('ac7-empty.xlsx'), { headerRow: 1 }), 'CORRUPT_FILE');
    expectCode(() => parseWorkbook(loadFixture('ac7-encrypted.xlsx'), { headerRow: 1 }), 'ENCRYPTED_FILE');
  });

  it('AC8：仅表头 Sheet → no_data；多 Sheet 中空 Sheet 独立标注 no_data', () => {
    const headerOnly = analyzeFixture('ac8-header-only.xlsx')[0];
    expect(headerOnly.status).toBe('no_data');
    expect(headerOnly.insightStatus).toBe('no_data');
    expect(headerOnly.columns).toEqual([]);
    const multi = analyzeFixture('ac8-empty-sheet-multi.xlsx');
    expect(multi).toHaveLength(2);
    expect(multi[0].status).toBe('has_data');
    expect(multi[0].insights.length).toBeGreaterThan(0);
    expect(multi[1].status).toBe('no_data');
    expect(multi[1].name).toBe('空白Sheet');
    expect(multi[1].warnings).toEqual([]);
    expect(multi[1].insights).toEqual([]);
  });

  it('AC6 多 Sheet 独立计算，不跨 Sheet 合并', () => {
    const sheets = analyzeFixture('ac6-multi-sheet.xlsx');
    expect(sheets.map((s) => s.name)).toEqual(['销售A', '销售B']);
    expect(sheets[0].insights[0].text).toBe(
      '[销售A] 区域：按销售额合计最高的是「华北」，销售额合计 200.00，占全部销售额合计的 57.1% —— 区域分组对比',
    );
    expect(sheets[1].insights[0].text).toBe(
      '[销售B] 区域：按销售额合计最高的是「华南」，销售额合计 400.00，占全部销售额合计的 80.0% —— 区域分组对比',
    );
    expect(sheets[0].insights[1].text).toContain('整体合计 350.00');
    expect(sheets[1].insights[1].text).toContain('整体合计 500.00');
  });

  it('.xls（BIFF8）可解析并生成洞察', () => {
    const sheet = analyzeFixture('sample-biff8.xls')[0];
    expect(sheet.status).toBe('has_data');
    expect(sheet.insights[0].text).toBe(
      '[Sheet1] 区域：按销售额合计最高的是「华北」，销售额合计 200.00，占全部销售额合计的 57.1% —— 区域分组对比',
    );
  });
});
