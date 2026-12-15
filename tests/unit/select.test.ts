import { describe, expect, it } from 'vitest';
import {
  isExcludedMetricName,
  selectDimensions,
  selectMetric,
} from '../../src/core/analyze/select';
import type { ColumnAnalysis } from '../../src/core/types';

type ColInput = Partial<ColumnAnalysis> & {
  index: number;
  name: string;
  participatingRows?: number;
  nonNumericCount?: number;
  nonNumericExamples?: string[];
};

function col(partial: ColInput): ColumnAnalysis {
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
    missingRate: partial.missingRate ?? { numerator: 0, denominator: Math.max(1, nonEmptyCount) },
    numeric:
      (partial.type ?? 'numeric') === 'numeric'
        ? partial.numeric ?? {
            sum: '100',
            mean: '10.00',
            min: '1',
            max: '20',
            participatingRows: partial.participatingRows ?? nonEmptyCount,
            nonNumericCount: partial.nonNumericCount ?? 0,
            nonNumericExamples: partial.nonNumericExamples ?? [],
          }
        : null,
    topValues: partial.type === 'text' ? partial.topValues ?? [] : null,
    uniqueCount: partial.uniqueCount ?? 0,
  };
}

describe('selectMetric：指标列 M 选择', () => {
  it('排除项：比率/单价/成本/标识型（排除优先于关键词）', () => {
    for (const name of ['利润率', '毛利率', '完成率', '销售占比', '百分比', '比例', '销售单价', '价格', '均价', '销售成本', '费用', '订单编号', '日期', '时间', '序号', 'user_id', 'ID', '年', '月', '日', '2024', '2024年']) {
      expect(isExcludedMetricName(name), name).toBe(true);
    }
    for (const name of ['销售额', '销量', '利润', '金额', '收入', '营收', '毛利', '数量', 'width']) {
      expect(isExcludedMetricName(name), name).toBe(false);
    }
  });

  it('关键词组优先级 1→2→3，同组按列顺序', () => {
    const cols = [
      col({ index: 0, name: '销量' }),
      col({ index: 1, name: '利润' }),
      col({ index: 2, name: '销售额' }),
      col({ index: 3, name: '金额' }),
    ];
    const m = selectMetric(cols)!;
    expect(m).toMatchObject({ columnIndex: 2, columnName: '销售额', reason: 'keyword', keywordGroup: 1 });

    const cols2 = [col({ index: 0, name: '数量' }), col({ index: 1, name: '毛利' })];
    expect(selectMetric(cols2)).toMatchObject({ columnIndex: 1, keywordGroup: 2 });
  });

  it('利润率含「率」被排除，不回退命中「利润」组', () => {
    const cols = [col({ index: 0, name: '利润率' }), col({ index: 1, name: '成本' })];
    expect(selectMetric(cols)).toBeNull();
  });

  it('无关键词命中时回退：未排除数值列中 nonEmptyCount 最大，并列列顺序靠前', () => {
    const cols = [
      col({ index: 0, name: 'A指标', nonEmptyCount: 5 }),
      col({ index: 1, name: 'B指标', nonEmptyCount: 8 }),
      col({ index: 2, name: 'C指标', nonEmptyCount: 8 }),
    ];
    expect(selectMetric(cols)).toMatchObject({ columnIndex: 1, reason: 'fallback', keywordGroup: null });
    const colsTie = [col({ index: 0, name: 'A指标', nonEmptyCount: 8 }), col({ index: 1, name: 'B指标', nonEmptyCount: 8 })];
    expect(selectMetric(colsTie)?.columnIndex).toBe(0);
  });

  it('无合格数值列或参与统计行数为 0 → null', () => {
    expect(selectMetric([col({ index: 0, name: '区域', type: 'text' })])).toBeNull();
    expect(selectMetric([col({ index: 0, name: '销售额', participatingRows: 0 })])).toBeNull();
  });

  it('回退忽略被排除列', () => {
    const cols = [
      col({ index: 0, name: '成本', nonEmptyCount: 10 }),
      col({ index: 1, name: '其他', nonEmptyCount: 4 }),
    ];
    expect(selectMetric(cols)).toMatchObject({ columnIndex: 1, reason: 'fallback' });
  });
});

describe('selectDimensions：维度列 D1/D2 选择', () => {
  const textCol = (index: number, name: string, uniqueCount: number, nonEmptyCount = 10) =>
    col({ index, name, type: 'text', uniqueCount, nonEmptyCount, topValues: [] });

  it('候选条件：text、unique 2–50（含边界）、非每行唯一、列名不排除', () => {
    const cols = [
      textCol(0, 'A', 1, 10), // unique 1 不入选
      textCol(1, 'B', 2, 10), // 2 入选
      textCol(2, 'C', 10, 10), // 每行唯一不入选
      textCol(3, 'D', 50, 100), // 50 入选
      textCol(4, 'E', 51, 100), // 51 不入选
      textCol(5, '日期列', 5, 10), // 名称排除
      textCol(6, 'user_id', 5, 10), // id 排除
      textCol(7, '年份', 5, 10), // 含「年」排除
    ];
    const dims = selectDimensions(cols);
    expect(dims.candidates).toEqual([1, 3]);
    expect(dims.d1).toBe(1);
    expect(dims.d2).toBe(3);
    expect(dims.reason).toBe('fallback');
  });

  it('关键词组优先级 1→2→3，组内按列顺序；未命中候选按列顺序补齐 D2（A5）', () => {
    const cols = [
      textCol(0, '备注A', 5),
      textCol(1, '门店', 5),
      textCol(2, '品类', 5),
      textCol(3, '区域', 5),
      textCol(4, '区域二', 5),
    ];
    const dims = selectDimensions(cols);
    expect(dims.d1).toBe(3); // 区域第一个（组1）
    expect(dims.d2).toBe(4); // 同组按列顺序优先于组2品类
    expect(dims.reason).toBe('keyword');

    const cols2 = [textCol(0, '备注A', 5), textCol(1, '品类', 5), textCol(2, '其他列', 5)];
    const dims2 = selectDimensions(cols2);
    expect(dims2.d1).toBe(1);
    expect(dims2.d2).toBe(0); // 未命中候选按列顺序补足
  });

  it('P3-2 维度名称排除 id 使用 ASCII 词边界：Paid/Valid/Video/Provider 不排除，ID/user_id/Order ID/订单id 排除', () => {
    const cols = [
      textCol(0, 'Paid', 3),
      textCol(1, 'Valid', 3),
      textCol(2, 'Video', 3),
      textCol(3, 'Provider', 3),
      textCol(4, 'ID', 3),
      textCol(5, 'user_id', 3),
      textCol(6, 'Order ID', 3),
      textCol(7, '订单id', 3),
      textCol(8, 'width', 3),
    ];
    const dims = selectDimensions(cols);
    expect(dims.candidates).toEqual([0, 1, 2, 3, 8]);
    expect(dims.d1).toBe(0);
    expect(dims.d2).toBe(1);
    expect(dims.reason).toBe('fallback');
  });

  it('无候选返回 none / null', () => {
    expect(selectDimensions([col({ index: 0, name: '销售额' })])).toEqual({
      candidates: [],
      d1: null,
      d2: null,
      reason: 'none',
    });
  });
});
