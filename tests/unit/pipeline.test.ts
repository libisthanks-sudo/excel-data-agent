import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeWorkbook } from '../../src/core/analyze/analyzeWorkbook';
import { AppError } from '../../src/core/errors';
import { runPipeline } from '../../src/core/pipeline/runPipeline';
import { parseWorkbook } from '../../src/core/parse/workbook';
import type { PhasePayload } from '../../src/core/pipeline/protocol';
import { fixturesDir, loadFixture } from './testUtils';

const expected = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'expected.json'), 'utf8'));

const SKIP_GENERIC = new Set([
  'ac7-not-excel.txt',
  'ac7-corrupt.xlsx',
  'ac7-empty.xlsx',
  'ac7-encrypted.xlsx',
  'ac7-encrypted.xlsx',
  'ac8-empty-workbook.xlsx',
  'merged-header.xlsx',
  'date-serial.xlsx',
]);

function compareSheet(actual: any, exp: any, fixture: string, sheetIdx: number) {
  const label = `${fixture}#${sheetIdx}`;
  expect(actual.status, label).toBe(exp.status);
  if (exp.status === 'no_data') {
    expect(actual.columns).toEqual([]);
    expect(actual.insights).toEqual([]);
    expect(actual.insightStatus).toBe('no_data');
    return;
  }
  expect(actual.sheetName ?? actual.name).toBe(exp.sheetName);
  if (exp.dataRowCount !== undefined) {
    expect(actual.dataRowCount, `${label} rows`).toBe(exp.dataRowCount);
  }
  if (exp.insights !== undefined) {
    expect(actual.insights.map((i: any) => i.text), `${label} insights`).toEqual(exp.insights);
  }
  if (exp.insightKinds !== undefined) {
    expect(actual.insights.map((i: any) => i.kind), `${label} kinds`).toEqual(exp.insightKinds);
  }
  if (exp.insightStatus !== undefined) {
    expect(actual.insightStatus, `${label} status`).toBe(exp.insightStatus);
  }
  if (exp.columns !== undefined) {
    expect(actual.columns.length, `${label} column count`).toBe(exp.columns.length);
    exp.columns.forEach((ec: any, i: number) => {
      const ac = actual.columns[i];
      for (const key of Object.keys(ec)) {
        if (key === 'numeric' && ec.numeric) {
          expect(ac.numeric, `${label} col ${i} numeric`).toMatchObject({
            sum: ec.numeric.sum,
            min: ec.numeric.min,
            max: ec.numeric.max,
            participatingRows: ec.numeric.participatingRows,
            nonNumericCount: ec.numeric.nonNumericCount,
            nonNumericExamples: ec.numeric.nonNumericExamples,
          });
          // independent mean is formatted 2dp
          expect(ac.numeric.mean, `${label} col ${i} mean`).toBe(ec.numeric.mean);
        } else if (key === 'topValues' && ec.topValues) {
          expect(ac.topValues, `${label} col ${i} topValues`).toEqual(ec.topValues);
        } else {
          expect(ac[key], `${label} col ${i} ${key}`).toEqual(ec[key]);
        }
      }
    });
  }
  if (exp.metric !== undefined) {
    if (exp.metric === null) {
      expect(actual.metric, `${label} metric`).toBeNull();
    } else {
      expect(actual.metric, `${label} metric`).toMatchObject({
        columnName: exp.metric.columnName,
        displayName: exp.metric.displayName,
        reason: exp.metric.reason,
      });
    }
  }
  if (exp.dimensions !== undefined) {
    const d1 = actual.dimensions.d1 === null ? null : actual.columns[actual.dimensions.d1].displayName;
    const d2 = actual.dimensions.d2 === null ? null : actual.columns[actual.dimensions.d2].displayName;
    expect({ d1, d2 }, `${label} dims`).toEqual(exp.dimensions);
  }
  if (exp.warnings !== undefined) {
    expect([...new Set(actual.warnings.map((w: any) => w.code))].sort(), `${label} warnings`).toEqual(
      [...new Set(exp.warnings)].sort(),
    );
  }
}

describe('夹具期望交叉校验（独立期望引擎 expected.json）', () => {
  for (const [fixture, exp] of Object.entries<any>(expected)) {
    if (SKIP_GENERIC.has(fixture)) continue;
    it(`${fixture} 与独立期望一致`, () => {
      const parsed = parseWorkbook(loadFixture(fixture), { headerRow: 1 }, fixture);
      const analysis = analyzeWorkbook(parsed);
      expect(analysis.sheetCount).toBe(exp.sheets.length);
      exp.sheets.forEach((es: any, i: number) => compareSheet(analysis.sheets[i], es, fixture, i));
      if (exp.reparseHeaderRow2) {
        const reparsed = analyzeWorkbook(parseWorkbook(loadFixture(fixture), { headerRow: 2 }, fixture), { headerRow: 2 });
        compareSheet(reparsed.sheets[0], exp.reparseHeaderRow2, `${fixture}@header2`, 0);
      }
    });
  }
});

describe('AC 关键断言补充', () => {
  it('AC1：3 条洞察、顺序固定、含 Sheet/列名/数值，且无「表现最好」价值判断', () => {
    const sheet = analyzeWorkbook(parseWorkbook(loadFixture('ac1-sales-1000.xlsx'), { headerRow: 1 })).sheets[0];
    expect(sheet.insights).toHaveLength(3);
    expect(sheet.insights.map((i) => i.kind)).toEqual(['best_group', 'overall_scale', 'secondary_group']);
    expect(sheet.insights.map((i) => i.order)).toEqual([1, 2, 3]);
    for (const ins of sheet.insights) {
      expect(ins.text.startsWith('[销售明细] ')).toBe(true);
      expect(ins.text).not.toContain('表现最好');
      expect(ins.trace.sheetName).toBe('销售明细');
    }
    expect(sheet.insights[0].trace).toMatchObject({ dimension: '区域', metric: '销售额' });
    expect(sheet.insights[1].text).toContain('参与统计 1000 行');
    expect(sheet.metric?.columnName).toBe('销售额');
    expect(sheet.dimensions.d1).toBe(1);
    expect(sheet.dimensions.d2).toBe(3);
  });

  it('AC2/AC4：非数值提示与概览警示；参与统计行数减少 10', () => {
    const sheet = analyzeWorkbook(parseWorkbook(loadFixture('ac4-nonnumeric-10.xlsx'), { headerRow: 1 })).sheets[0];
    const sales = sheet.columns.find((c) => c.name === '销售额')!;
    expect(sales.numeric?.participatingRows).toBe(990);
    expect(sales.numeric?.nonNumericCount).toBe(10);
    expect(sales.numeric?.nonNumericExamples).toEqual(['N/A', '—']);
    expect(sheet.insights[2].kind).toBe('non_numeric_quality');
    expect(sheet.insights[2].text).toBe(
      '[销售明细] 销售额：含 10 个非数值内容（如 N/A、—），未计入统计 —— 数据格式需关注',
    );
    expect(sheet.warnings.some((w) => w.code === 'MIXED_NON_NUMERIC' && w.message.includes('销售额'))).toBe(true);
  });

  it('AC3a+AC4 叠加：洞察 3 为缺失提示，非数值仅在概览', () => {
    const sheet = analyzeWorkbook(parseWorkbook(loadFixture('ac3-ac4-combined.xlsx'), { headerRow: 1 })).sheets[0];
    expect(sheet.insights[2].kind).toBe('missing_quality');
    expect(sheet.insights[2].text).toBe(
      '[销售明细] 备注：缺失 50 行，占 5.0%（总 1000 行）—— 数据完整性需关注',
    );
    expect(sheet.warnings.some((w) => w.code === 'MIXED_NON_NUMERIC')).toBe(true);
    expect(sheet.warnings.some((w) => w.code === 'MISSING_RATE_HIGH')).toBe(false);
  });

  it('AC3b：缺失 <5% 不进入洞察，仅在概览展示', () => {
    const sheet = analyzeWorkbook(parseWorkbook(loadFixture('ac3b-missing-lt5pct.xlsx'), { headerRow: 1 })).sheets[0];
    const remark = sheet.columns.find((c) => c.name === '备注')!;
    expect(remark.missingCount).toBe(49);
    expect(sheet.insights.some((i) => i.kind === 'missing_quality')).toBe(false);
    expect(sheet.insights[2].kind).toBe('secondary_group');
  });

  it('AC18：D1 为空行不参与排名但计入占比分母', () => {
    const sheet = analyzeWorkbook(parseWorkbook(loadFixture('ac18-empty-d1.xlsx'), { headerRow: 1 })).sheets[0];
    const ins = sheet.insights[0];
    expect(ins.kind).toBe('best_group');
    // 空区域 5 行 × 2000 = 10,000 计入 totalM 分母，不计入任何分组
    expect(ins.trace.emptyDimRowsM).toBe('10,000.00');
    expect(ins.trace.totalM).toBe('1,495,150.00');
    expect(ins.trace.dimensionValue).toBe('西南');
    expect(ins.trace.groupSum).toBe('373,560.00');
    expect(ins.text).toContain('占全部销售额合计的 25.0%');
  });

  it('AC19：成本/利润率/单价被排除，不输出数值洞察；仅利润率列显示未识别', () => {
    for (const file of ['ac19-region-cost.xlsx', 'ac19-region-ratio.xlsx', 'ac19-region-price.xlsx']) {
      const sheet = analyzeWorkbook(parseWorkbook(loadFixture(file), { headerRow: 1 })).sheets[0];
      expect(sheet.metric, file).toBeNull();
      expect(sheet.insights, file).toHaveLength(1);
      expect(sheet.insights[0].kind, file).toBe('category_distribution');
      expect(sheet.insights[0].text, file).toContain('出现次数最多的是');
      expect(sheet.insights[0].text, file).not.toContain('合计');
    }
    const ratioOnly = analyzeWorkbook(parseWorkbook(loadFixture('ac19-ratio-only.xlsx'), { headerRow: 1 })).sheets[0];
    expect(ratioOnly.metric).toBeNull();
    expect(ratioOnly.insights).toEqual([]);
    expect(ratioOnly.insightStatus).toBe('no_metric_no_dimension');
  });

  it('AC20：仅数值列跳过洞察 1，仅输出洞察 2 一条', () => {
    const sheet = analyzeWorkbook(parseWorkbook(loadFixture('ac20-numeric-only.xlsx'), { headerRow: 1 })).sheets[0];
    expect(sheet.insights).toHaveLength(1);
    expect(sheet.insights[0].kind).toBe('overall_scale');
    expect(sheet.insights[0].order).toBe(1);
    expect(sheet.insights[0].text).toBe('[Sheet1] 销售额：整体合计 1,000.00，均值 250.00，参与统计 4 行 —— 整体规模');
  });

  it('重复列名：displayName 消歧并贯穿洞察，原始 name 保留', () => {
    const sheet = analyzeWorkbook(parseWorkbook(loadFixture('dup-columns.xlsx'), { headerRow: 1 })).sheets[0];
    expect(sheet.columns.map((c) => c.name)).toEqual(['区域', '品类', '销售额', '门店', '备注', '销售额']);
    expect(sheet.columns.map((c) => c.displayName)).toEqual([
      '区域',
      '品类',
      '销售额（C列）',
      '门店',
      '备注',
      '销售额（F列）',
    ]);
    expect(new Set(sheet.columns.map((c) => c.displayName)).size).toBe(sheet.columns.length);
    expect(sheet.metric?.displayName).toBe('销售额（C列）');
    expect(sheet.insights[0].text).toContain('按销售额（C列）合计最高的是');
    expect(sheet.insights[1].text).toContain('销售额（C列）：整体合计');
  });

  it('AC8 空工作簿 → EMPTY_WORKBOOK', () => {
    expect(() => parseWorkbook(loadFixture('ac8-empty-workbook.xlsx'), { headerRow: 1 })).toThrowError(AppError);
    try {
      parseWorkbook(loadFixture('ac8-empty-workbook.xlsx'), { headerRow: 1 });
    } catch (err) {
      expect((err as AppError).code).toBe('EMPTY_WORKBOOK');
    }
  });

  it('AC17：纯文本无指标列只输出 1 条类别分布，命名空列/缺失提示仅在概览', () => {
    const sheet = analyzeWorkbook(parseWorkbook(loadFixture('ac17-text-only.xlsx'), { headerRow: 1 })).sheets[0];
    expect(sheet.metric).toBeNull();
    expect(sheet.insights).toHaveLength(1);
    expect(sheet.insights[0].kind).toBe('category_distribution');
    expect(sheet.insights[0].text).toBe('[Sheet1] 区域：出现次数最多的是「华东」（10 行，占 50.0%）—— 类别分布');
    expect(sheet.warnings.some((w) => w.code === 'EMPTY_COLUMN')).toBe(true);
    expect(sheet.columns.find((c) => c.name === '备注')?.missingCount).toBe(2);
  });
});

describe('runPipeline：阶段事件、timings 与错误', () => {
  it('阶段顺序固定：read → parse_sheet × y → overview → insights，并输出 RESULT 数据', async () => {
    const phases: PhasePayload[] = [];
    let tick = 0;
    const result = await runPipeline({
      bytes: new Uint8Array(loadFixture('ac6-multi-sheet.xlsx')),
      fileName: 'ac6-multi-sheet.xlsx',
      fileSize: loadFixture('ac6-multi-sheet.xlsx').byteLength,
      headerRow: 1,
      arrayBufferMs: 3,
      emit: (ev) => phases.push(ev),
      now: () => (tick += 1),
      yieldToEventLoop: async () => {},
    });
    expect(phases.map((p) => `${p.phase}:${p.status}${p.sheetIndex !== undefined ? `:${p.sheetIndex}` : ''}`)).toEqual([
      'read:start',
      'read:end',
      'parse_sheet:start:0',
      'parse_sheet:end:0',
      'parse_sheet:start:1',
      'parse_sheet:end:1',
      'overview:start',
      'overview:end',
      'insights:start',
      'insights:end',
    ]);
    const parseStarts = phases.filter((p) => p.phase === 'parse_sheet' && p.status === 'start');
    expect(parseStarts[0]).toMatchObject({ sheetIndex: 0, sheetCount: 2, sheetName: '销售A' });
    expect(parseStarts[1]).toMatchObject({ sheetIndex: 1, sheetCount: 2, sheetName: '销售B' });
    expect(result.analysis.sheetCount).toBe(2);
    expect(result.analysis.fileName).toBe('ac6-multi-sheet.xlsx');
    expect(result.analysis.sheets[0].insights.length).toBeGreaterThan(0);
    expect(result.timings.arrayBufferMs).toBe(3);
    for (const key of ['guardMs', 'xlsxReadMs', 'parseSheetsMs', 'overviewMs', 'insightsMs'] as const) {
      expect(result.timings[key]).toBeGreaterThanOrEqual(0);
    }
    expect(result.elapsedMs).toBeGreaterThanOrEqual(3);
  });

  it('同一输入连续两次分析结果深度相等（确定性）', async () => {
    const bytes = new Uint8Array(loadFixture('ac1-sales-1000.xlsx'));
    const run = () =>
      runPipeline({
        bytes,
        fileName: 'ac1.xlsx',
        fileSize: bytes.byteLength,
        headerRow: 1,
        arrayBufferMs: 0,
        emit: () => {},
        yieldToEventLoop: async () => {},
      });
    const a = await run();
    const b = await run();
    expect(a.analysis).toEqual(b.analysis);
  });

  it('护栏超限错误在 read 阶段抛出，不产生结果', async () => {
    const bytes = new Uint8Array(loadFixture('ac7-encrypted.xlsx'));
    const phases: PhasePayload[] = [];
    await expect(
      runPipeline({
        bytes,
        fileName: 'ac7-encrypted.xlsx',
        fileSize: bytes.byteLength,
        headerRow: 1,
        arrayBufferMs: 0,
        emit: (p) => phases.push(p),
        yieldToEventLoop: async () => {},
      }),
    ).rejects.toMatchObject({ code: 'ENCRYPTED_FILE' });
    expect(phases.map((p) => `${p.phase}:${p.status}`)).toEqual(['read:start']);
  });

  it('headerRow 重新解析产生不同结果（ac5-title-row）', async () => {
    const bytes = new Uint8Array(loadFixture('ac5-title-row.xlsx'));
    const run = (headerRow: number) =>
      runPipeline({
        bytes,
        fileName: 'ac5-title-row.xlsx',
        fileSize: bytes.byteLength,
        headerRow,
        arrayBufferMs: 0,
        emit: () => {},
        yieldToEventLoop: async () => {},
      });
    const first = await run(1);
    expect(first.analysis.sheets[0].warnings.some((w) => w.code === 'HEADER_ANOMALY')).toBe(true);
    const second = await run(2);
    expect(second.analysis.sheets[0].warnings.some((w) => w.code === 'HEADER_ANOMALY')).toBe(false);
    expect(second.analysis.sheets[0].headerRow).toBe(2);
    expect(second.analysis.sheets[0].columns.map((c) => c.name)).toEqual(['区域', '销售额']);
  });
});
