import { describe, expect, it } from 'vitest';
import { analyzeAoa, analyzeFixture } from './testUtils';

/**
 * 手算黄金样例 G1–G3（design/golden-cases.md）：期望值硬编码，不调用被测实现生成期望（评审 P2-5）。
 */

describe('黄金样例 G1：80% 阈值 + 分组并列 + D1 为空 + 混合非数值 + 缺失 10%', () => {
  const sheets = analyzeFixture('golden-g1.xlsx');
  const sheet = sheets[0];

  it('列类型与统计（手算值）', () => {
    expect(sheet.name).toBe('样例G1');
    expect(sheet.dataRowCount).toBe(10);
    expect(sheet.skippedEmptyRows).toBe(0);
    expect(sheet.skippedUnnamedEmptyCols).toBe(0);
    expect(sheet.columns.map((c) => [c.name, c.type])).toEqual([
      ['区域', 'text'],
      ['销量', 'numeric'],
      ['销售额', 'numeric'],
      ['成本', 'numeric'],
      ['备注', 'text'],
    ]);

    const sales = sheet.columns.find((c) => c.name === '销量')!;
    expect(sales.numeric).toEqual({
      sum: '100',
      mean: '25',
      min: '10',
      max: '40',
      participatingRows: 4,
      nonNumericCount: 1,
      nonNumericExamples: ['N/A'],
    });
    expect(sales.missingCount).toBe(5);
    expect(sales.missingRate).toEqual({ numerator: 5, denominator: 10 });

    const amount = sheet.columns.find((c) => c.name === '销售额')!;
    expect(amount.numeric?.sum).toBe('750');
    expect(amount.numeric?.mean).toBe('75');
    expect(amount.numeric?.participatingRows).toBe(10);
    expect(amount.numeric?.min).toBe('20');
    expect(amount.numeric?.max).toBe('100');

    const cost = sheet.columns.find((c) => c.name === '成本')!;
    expect(cost.numeric?.sum).toBe('450');

    const region = sheet.columns.find((c) => c.name === '区域')!;
    expect(region.topValues).toEqual([
      { value: '华东', count: 3, ratio: { numerator: 3, denominator: 8 } },
      { value: '华北', count: 3, ratio: { numerator: 3, denominator: 8 } },
      { value: '华南', count: 2, ratio: { numerator: 2, denominator: 8 } },
    ]);
    expect(region.missingCount).toBe(2);

    const remark = sheet.columns.find((c) => c.name === '备注')!;
    expect(remark.uniqueCount).toBe(10);
    expect(remark.topValues?.map((t) => t.value)).toEqual(['备注1', '备注2', '备注3']);
  });

  it('指标/维度选择与洞察文本（严格全等）', () => {
    expect(sheet.metric).toMatchObject({ columnName: '销售额', displayName: '销售额', reason: 'keyword', keywordGroup: 1 });
    expect(sheet.dimensions).toMatchObject({ d1: 0, d2: null, reason: 'keyword' });
    expect(sheet.insights.map((i) => i.kind)).toEqual(['best_group', 'overall_scale', 'missing_quality']);
    expect(sheet.insights.map((i) => i.text)).toEqual([
      '[样例G1] 区域：按销售额合计最高的是「华东」，销售额合计 300.00，占全部销售额合计的 40.0% —— 区域分组对比',
      '[样例G1] 销售额：整体合计 750.00，均值 75.00，参与统计 10 行 —— 整体规模',
      '[样例G1] 销量：缺失 5 行，占 50.0%（总 10 行）—— 数据完整性需关注',
    ]);
    expect(sheet.insights.map((i) => i.order)).toEqual([1, 2, 3]);
    expect(sheet.insightStatus).toBe('ok');
    expect(sheet.insights[0].trace.percentage).toBe('40.0');
    expect(sheet.insights[0].trace.groupSum).toBe('300.00');
    expect(sheet.insights[0].trace.totalM).toBe('750.00');
    expect(sheet.insights[0].trace.emptyDimRowsM).toBe('50.00');
  });

  it('警示：缺失率 >30% 与混入非数值', () => {
    const codes = sheet.warnings.map((w) => w.code);
    expect(codes).toContain('MISSING_RATE_HIGH');
    expect(codes).toContain('MIXED_NON_NUMERIC');
    expect(codes).not.toContain('HEADER_ANOMALY');
  });

  it('变体：把销量第 2 行改为文本 x → 3/5 = 60% < 80% 变为 text 列', () => {
    const rows = [
      ['区域', '销量', '销售额'],
      ['华东', 'x', 100],
      ['华东', 20, 100],
      ['华东', 30, 100],
      ['华北', 40, 100],
      ['华北', 'N/A', 100],
    ];
    const variant = analyzeAoa(rows);
    const col = variant.columns.find((c) => c.name === '销量')!;
    expect(col.type).toBe('text');
    expect(col.numeric).toBeNull();
  });
});

describe('黄金样例 G2：缺失率恰好 5% 准入洞察 3a', () => {
  const sheets = analyzeFixture('golden-g2.xlsx');
  const sheet = sheets[0];

  it('洞察文本与统计', () => {
    expect(sheet.name).toBe('样例G2');
    expect(sheet.dataRowCount).toBe(20);
    expect(sheet.insights.map((i) => i.text)).toEqual([
      '[样例G2] 区域：按销售额合计最高的是「华东」，销售额合计 100.00，占全部销售额合计的 50.0% —— 区域分组对比',
      '[样例G2] 销售额：整体合计 200.00，均值 10.00，参与统计 20 行 —— 整体规模',
      '[样例G2] 备注：缺失 1 行，占 5.0%（总 20 行）—— 数据完整性需关注',
    ]);
    expect(sheet.warnings).toEqual([]);
  });

  it('边界对照：21 行缺 1 行 = 4.8% 不命中洞察 3a', () => {
    const rows: unknown[][] = [['区域', '销售额', '备注']];
    for (let i = 0; i < 10; i += 1) rows.push(['华东', 10, `备注${i + 1}`]);
    for (let i = 0; i < 10; i += 1) rows.push(['华北', 10, `备注${i + 11}`]);
    rows.push(['华北', 10, null]); // 第 21 行，共 20 个备注非空? 这里构成 21 行里缺 1 个
    const variant = analyzeAoa(rows, 1, 'Sheet1');
    // 21 个数据行，其中 20 个备注 → 1/21 ≈ 4.8% < 5%
    expect(variant.dataRowCount).toBe(21);
    const remark = variant.columns.find((c) => c.name === '备注')!;
    expect(remark.missingCount).toBe(1);
    // 1/21 ≈ 4.8% < 5% 不命中洞察 3a；备注每行唯一非维度；无第 3 条
    expect(variant.insights.map((i) => i.kind)).toEqual(['best_group', 'overall_scale']);
  });
});

describe('黄金样例 G3：totalM == 0 的占比文案（— 后不带 %）', () => {
  const sheets = analyzeFixture('golden-g3.xlsx');
  const sheet = sheets[0];

  it('洞察文本、统计与 trace', () => {
    expect(sheet.name).toBe('退货明细');
    expect(sheet.insights.map((i) => i.text)).toEqual([
      '[退货明细] 区域：按销售额合计最高的是「华东」，销售额合计 120.00，占全部销售额合计的 — —— 区域分组对比',
      '[退货明细] 销售额：整体合计 0.00，均值 0.00，参与统计 5 行 —— 整体规模',
    ]);
    expect(sheet.insights.map((i) => i.kind)).toEqual(['best_group', 'overall_scale']);
    expect(sheet.insights[0].trace.percentage).toBe('—');
    for (const ins of sheet.insights) {
      expect(ins.text).not.toContain('—%');
      expect(ins.text).not.toContain('NaN');
      expect(ins.text).not.toContain('Infinity');
    }
  });

  it('totalM < 0 同样输出 —（不带 %）', () => {
    const sheetsNeg = analyzeFixture('totalm-negative.xlsx');
    const s = sheetsNeg[0];
    expect(s.insights.map((i) => i.text)).toEqual([
      '[退货明细] 区域：按销售额合计最高的是「华东」，销售额合计 100.00，占全部销售额合计的 — —— 区域分组对比',
      '[退货明细] 销售额：整体合计 -100.00，均值 -25.00，参与统计 4 行 —— 整体规模',
    ]);
    expect(s.insights[0].trace.percentage).toBe('—');
  });
});
