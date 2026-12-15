import { describe, expect, it } from 'vitest';
import { generateInsights } from '../../src/core/analyze/insights';
import type { ColumnAnalysis, RowSource } from '../../src/core/types';
import { analyzeAoa } from './testUtils';

function mkCol(partial: Partial<ColumnAnalysis> & { index: number; name: string }): ColumnAnalysis {
  const nonEmptyCount = partial.nonEmptyCount ?? 10;
  return {
    index: partial.index,
    excelLetter: partial.excelLetter ?? String.fromCharCode(65 + partial.index),
    name: partial.name,
    displayName: partial.displayName ?? partial.name,
    type: partial.type ?? 'numeric',
    isNamedEmpty: partial.isNamedEmpty ?? false,
    nonEmptyCount,
    missingCount: partial.missingCount ?? 0,
    missingRate: partial.missingRate ?? { numerator: partial.missingCount ?? 0, denominator: 10 },
    numeric:
      (partial.type ?? 'numeric') === 'numeric'
        ? partial.numeric ?? {
            sum: '100',
            mean: '10.00',
            min: '1',
            max: '20',
            participatingRows: 10,
            nonNumericCount: 0,
            nonNumericExamples: [],
          }
        : null,
    topValues:
      partial.type === 'text'
        ? partial.topValues ?? [{ value: 'X', count: 10, ratio: { numerator: 10, denominator: 10 } }]
        : null,
    uniqueCount: partial.uniqueCount ?? 0,
  };
}

describe('洞察规则矩阵补充（data-model.md §5）', () => {
  it('无指标兜底：D1 为空行不计入 k 但计入分母；并列取首次出现顺序', () => {
    const sheet = analyzeAoa([
      ['区域', '备注'],
      ['华东', 'A'],
      ['华东', 'B'],
      [null, 'C'],
      ['华北', 'D'],
    ]);
    expect(sheet.metric).toBeNull();
    expect(sheet.insights).toHaveLength(1);
    expect(sheet.insights[0].kind).toBe('category_distribution');
    expect(sheet.insights[0].text).toBe('[Sheet1] 区域：出现次数最多的是「华东」（2 行，占 50.0%）—— 类别分布');
    expect(sheet.insights[0].trace).toMatchObject({ count: 2, denominator: 4, percentage: '50.0' });
  });

  it('洞察 3a 缺失 5% 并列：取列顺序靠前；排除命名空列', () => {
    const rows: unknown[][] = [['区域', '品类', '销售额']];
    for (let i = 0; i < 20; i += 1) {
      rows.push([i === 19 ? null : i < 10 ? '华东' : '华北', i === 19 ? null : i % 2 === 0 ? '数码' : '家居', 10]);
    }
    const sheet = analyzeAoa(rows);
    expect(sheet.insights[2].kind).toBe('missing_quality');
    expect(sheet.insights[2].text).toBe('[Sheet1] 区域：缺失 1 行，占 5.0%（总 20 行）—— 数据完整性需关注');
  });

  it('洞察 3b：非数值 ≥5 且参与行数 >0；4 个不命中；示例去重保序≤3；并列列顺序', () => {
    const mkRows = (badCount: number) => {
      const rows: unknown[][] = [['区域', '销售额']];
      for (let i = 0; i < 100; i += 1) {
        const sales = i < badCount ? (i % 2 === 0 ? 'N/A' : '—') : 10;
        rows.push([i % 2 === 0 ? '华东' : '华北', sales]);
      }
      return rows;
    };
    const hit = analyzeAoa(mkRows(5));
    expect(hit.insights[2].kind).toBe('non_numeric_quality');
    expect(hit.insights[2].text).toBe(
      '[Sheet1] 销售额：含 5 个非数值内容（如 N/A、—），未计入统计 —— 数据格式需关注',
    );
    const miss = analyzeAoa(mkRows(4));
    expect(miss.insights.map((i) => i.kind)).toEqual(['best_group', 'overall_scale']);
  });

  it('洞察 3b 示例最多 3 个不同值（首次出现顺序）', () => {
    const rows: unknown[][] = [['区域', '销售额']];
    const bad = ['N/A', '—', 'N/A', '缺失', '错误', '—'];
    for (let i = 0; i < 100; i += 1) {
      rows.push([i % 2 === 0 ? '华东' : '华北', i < bad.length ? bad[i] : 10]);
    }
    const sheet = analyzeAoa(rows);
    expect(sheet.insights[2].text).toContain('含 6 个非数值内容（如 N/A、—、缺失），未计入统计');
  });

  it('洞察 1 跳过时洞察 3 仍按 a→b→c 独立尝试（3c 可递补）；D2 totalM<=0 输出 —', () => {
    const columns: ColumnAnalysis[] = [
      mkCol({ index: 0, name: '区域', type: 'text', uniqueCount: 2, nonEmptyCount: 10 }),
      mkCol({ index: 1, name: '品类', type: 'text', uniqueCount: 2, nonEmptyCount: 10 }),
      mkCol({
        index: 2,
        name: '销售额',
        numeric: {
          sum: '80',
          mean: '10.00',
          min: '10',
          max: '10',
          participatingRows: 8,
          nonNumericCount: 2,
          nonNumericExamples: ['N/A'],
        },
      }),
    ];
    const rows: RowSource = {
      rowCount: 10,
      getNumeric(row, col) {
        if (col !== 2) return null;
        return row < 2 ? null : '10';
      },
      getText(row, col) {
        if (col === 0) return row === 0 ? 'A' : row === 1 ? 'B' : null;
        if (col === 1) return row % 2 === 0 ? 'C' : 'D';
        return null;
      },
    };
    const result = generateInsights({
      sheetName: 'S',
      sheetIndex: 0,
      dataRowCount: 10,
      headerRow: 1,
      status: 'has_data',
      columns,
      rows,
      metric: { columnIndex: 2, columnName: '销售额', displayName: '销售额', reason: 'keyword', keywordGroup: 1 },
      dimensions: { candidates: [0, 1], d1: 0, d2: 1, reason: 'keyword' },
    });
    expect(result.insightStatus).toBe('ok');
    expect(result.insights.map((i) => i.kind)).toEqual(['overall_scale', 'secondary_group']);
    expect(result.insights.map((i) => i.order)).toEqual([1, 2]);
    expect(result.insights[1].text).toBe(
      '[S] 品类：按销售额合计最高的是「C」，销售额合计 40.00，占全部销售额合计的 50.0% —— 品类分组对比',
    );
  });

  it('D2 次选维度 totalM < 0 时同样输出 —（不带 %）', () => {
    const columns: ColumnAnalysis[] = [
      mkCol({ index: 0, name: '销售额', numeric: { sum: '-100', mean: '-25.00', min: '-50', max: '-20', participatingRows: 4, nonNumericCount: 0, nonNumericExamples: [] } }),
      mkCol({ index: 1, name: '品类', type: 'text', uniqueCount: 2 }),
    ];
    const rows: RowSource = {
      rowCount: 4,
      getNumeric(row, col) {
        if (col !== 0) return null;
        return ['-20', '-30', '-50', '-25'][row]; // C=-50, D=-75? 修正下方文本断言
      },
      getText(row, col) {
        if (col !== 1) return null;
        return row < 2 ? 'C' : 'D';
      },
    };
    // 实际 C 组 = -20 + -30 = -50；D 组 = -50 + -25 = -75；totalM=-100 → 最高为 C（-50）
    const result = generateInsights({
      sheetName: 'S',
      sheetIndex: 0,
      dataRowCount: 4,
      headerRow: 1,
      status: 'has_data',
      columns,
      rows,
      metric: { columnIndex: 0, columnName: '销售额', displayName: '销售额', reason: 'keyword', keywordGroup: 1 },
      dimensions: { candidates: [1], d1: null, d2: 1, reason: 'keyword' },
    });
    expect(result.insights.map((i) => i.kind)).toEqual(['overall_scale', 'secondary_group']);
    expect(result.insights[1].text).toBe(
      '[S] 品类：按销售额合计最高的是「C」，销售额合计 -50.00，占全部销售额合计的 — —— 品类分组对比',
    );
    expect(result.insights[1].trace.percentage).toBe('—');
  });

  it('无指标无维度：insightStatus=no_metric_no_dimension，0 条洞察', () => {
    const result = generateInsights({
      sheetName: 'S',
      sheetIndex: 0,
      dataRowCount: 5,
      headerRow: 1,
      status: 'has_data',
      columns: [mkCol({ index: 0, name: '利润率', type: 'numeric' })],
      rows: { rowCount: 5, getNumeric: () => null, getText: () => null },
      metric: null,
      dimensions: { candidates: [], d1: null, d2: null, reason: 'none' },
    });
    expect(result).toEqual({ insights: [], insightStatus: 'no_metric_no_dimension' });
  });

  it('no_data 输入返回空洞察与 no_data 状态', () => {
    const result = generateInsights({
      sheetName: 'S',
      sheetIndex: 0,
      dataRowCount: 0,
      headerRow: 1,
      status: 'no_data',
      columns: [],
      rows: { rowCount: 0, getNumeric: () => null, getText: () => null },
      metric: null,
      dimensions: { candidates: [], d1: null, d2: null, reason: 'none' },
    });
    expect(result).toEqual({ insights: [], insightStatus: 'no_data' });
  });
});
