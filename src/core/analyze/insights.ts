import Big from 'big.js';
import { formatCount, formatMean, formatNumber, formatPercentRatio, formatRatioPercent } from '../format/numbers';
import {
  CELL_EMPTY,
  CELL_NUM_NUMBER,
  CELL_NUM_STRING,
  type ColumnAnalysis,
  type DimensionSelection,
  type Insight,
  type MetricSelection,
  type RawSheet,
  type RowSource,
  type SheetAnalysis,
} from '../types';
import { isMissingRateAtLeast5 } from './stats';

/**
 * 洞察规则引擎（data-model.md §5）——唯一产出洞察文本的位置。
 * 全部模板中的 `%` 由模板保留，formatRatioPercent/formatPercentRatio 返回纯数值（P2-1 方案 B）。
 */

export interface GenerateInsightsInput {
  sheetName: string;
  sheetIndex: number;
  dataRowCount: number;
  headerRow: number;
  status: 'has_data' | 'no_data';
  columns: ColumnAnalysis[];
  rows: RowSource;
  metric: MetricSelection | null;
  dimensions: DimensionSelection;
}

export interface GenerateInsightsResult {
  insights: Insight[];
  insightStatus: SheetAnalysis['insightStatus'];
}

/** 从 RawSheet 的紧凑列存储创建行级访问器（列索引 = RawSheet.columns 下标） */
export function createRowSource(rawSheet: RawSheet): RowSource {
  const lookups = rawSheet.columns;
  return {
    rowCount: rawSheet.dataRowCount,
    getNumeric(row: number, columnIndex: number): string | null {
      const col = lookups[columnIndex];
      if (!col) return null;
      const k = col.cells.kinds[row];
      if (k === CELL_NUM_NUMBER) return String(col.cells.nums[row]);
      if (k === CELL_NUM_STRING) return col.cells.texts[row];
      return null;
    },
    getText(row: number, columnIndex: number): string | null {
      const col = lookups[columnIndex];
      if (!col) return null;
      const k = col.cells.kinds[row];
      if (k === undefined || k === CELL_EMPTY) return null;
      if (k === CELL_NUM_NUMBER) return String(col.cells.nums[row]);
      const text = col.cells.texts[row];
      return text === null || text === undefined || text === '' ? null : text;
    },
  };
}

interface DimensionGroupResult {
  groupValue: string;
  groupSum: Big;
  groupFirstSeenIndex: number;
  emptyDimRowsM: Big;
}

interface GroupEntry {
  sum: Big;
  validCount: number;
  firstIndex: number;
}

function computeBestGroup(
  rows: RowSource,
  dataRowCount: number,
  dimColIndex: number,
  metricColIndex: number,
): DimensionGroupResult | null {
  const groups = new Map<string, GroupEntry>();
  let emptyDimRowsM = new Big(0);
  for (let row = 0; row < dataRowCount; row += 1) {
    const dimValue = rows.getText(row, dimColIndex);
    const mValue = rows.getNumeric(row, metricColIndex);
    if (dimValue === null) {
      if (mValue !== null) emptyDimRowsM = emptyDimRowsM.plus(mValue);
      continue;
    }
    let entry = groups.get(dimValue);
    if (!entry) {
      entry = { sum: new Big(0), validCount: 0, firstIndex: row };
      groups.set(dimValue, entry);
    }
    if (mValue !== null) {
      entry.sum = entry.sum.plus(mValue);
      entry.validCount += 1;
    }
  }
  let best: { value: string; entry: GroupEntry } | null = null;
  for (const [value, entry] of groups) {
    if (entry.validCount === 0) continue;
    // 并列取首次出现顺序（Map 插入顺序即首次出现顺序；仅严格大于才替换）
    if (best === null || entry.sum.gt(best.entry.sum)) {
      best = { value, entry };
    }
  }
  if (!best) return null;
  return {
    groupValue: best.value,
    groupSum: best.entry.sum,
    groupFirstSeenIndex: best.entry.firstIndex,
    emptyDimRowsM,
  };
}

function buildGroupInsightText(
  sheetName: string,
  dimCol: ColumnAnalysis,
  metricCol: ColumnAnalysis,
  best: DimensionGroupResult,
  totalM: Big,
): { text: string; percentage: string } {
  const groupSumText = formatNumber(best.groupSum);
  const prefix = `[${sheetName}] ${dimCol.displayName}：按${metricCol.displayName}合计最高的是「${best.groupValue}」，${metricCol.displayName}合计 ${groupSumText}，`;
  if (totalM.gt(0)) {
    const pct = formatPercentRatio(best.groupSum, totalM);
    return {
      text: `${prefix}占全部${metricCol.displayName}合计的 ${pct}% —— ${dimCol.displayName}分组对比`,
      percentage: pct,
    };
  }
  return {
    text: `${prefix}占全部${metricCol.displayName}合计的 — —— ${dimCol.displayName}分组对比`,
    percentage: '—',
  };
}

export function generateInsights(input: GenerateInsightsInput): GenerateInsightsResult {
  const { sheetName, sheetIndex, dataRowCount, status, columns, rows, metric, dimensions } = input;

  if (status === 'no_data') {
    return { insights: [], insightStatus: 'no_data' };
  }

  const colByIndex = new Map<number, ColumnAnalysis>();
  for (const col of columns) colByIndex.set(col.index, col);

  // 无指标列兜底（与洞察 3 互斥）
  if (metric === null) {
    if (dimensions.d1 === null) {
      return { insights: [], insightStatus: 'no_metric_no_dimension' };
    }
    const d1Col = colByIndex.get(dimensions.d1);
    if (!d1Col || !d1Col.topValues || d1Col.topValues.length === 0) {
      return { insights: [], insightStatus: 'no_metric_no_dimension' };
    }
    const top = d1Col.topValues[0];
    const k = top.count;
    const p = formatRatioPercent({ numerator: k, denominator: dataRowCount });
    const text = `[${sheetName}] ${d1Col.displayName}：出现次数最多的是「${top.value}」（${formatCount(k)} 行，占 ${p}%）—— 类别分布`;
    const insight: Insight = {
      kind: 'category_distribution',
      order: 1,
      sheetIndex,
      sheetName,
      text,
      trace: {
        sheetName,
        dimension: d1Col.displayName,
        dimensionValue: top.value,
        count: k,
        denominator: dataRowCount,
        percentage: p,
      },
    };
    return { insights: [insight], insightStatus: 'ok' };
  }

  const metricCol = colByIndex.get(metric.columnIndex);
  if (!metricCol || !metricCol.numeric) {
    return { insights: [], insightStatus: 'no_metric_no_dimension' };
  }
  const totalM = new Big(metricCol.numeric.sum);
  const insights: Insight[] = [];

  // 洞察 1：最佳分组（D1）
  if (dimensions.d1 !== null) {
    const d1Col = colByIndex.get(dimensions.d1);
    if (d1Col) {
      const best = computeBestGroup(rows, dataRowCount, dimensions.d1, metric.columnIndex);
      if (best) {
        const { text, percentage } = buildGroupInsightText(sheetName, d1Col, metricCol, best, totalM);
        insights.push({
          kind: 'best_group',
          order: 1,
          sheetIndex,
          sheetName,
          text,
          trace: {
            sheetName,
            dimension: d1Col.displayName,
            dimensionValue: best.groupValue,
            metric: metricCol.displayName,
            groupSum: formatNumber(best.groupSum),
            totalM: formatNumber(totalM),
            percentage,
            emptyDimRowsM: formatNumber(best.emptyDimRowsM),
            groupFirstSeenIndex: best.groupFirstSeenIndex,
          },
        });
      }
    }
  }

  // 洞察 2：整体规模（必输出）
  const meanText = formatMean(metricCol.numeric.sum, metricCol.numeric.participatingRows);
  const totalText = formatNumber(metricCol.numeric.sum);
  insights.push({
    kind: 'overall_scale',
    order: 2,
    sheetIndex,
    sheetName,
    text: `[${sheetName}] ${metricCol.displayName}：整体合计 ${totalText}，均值 ${meanText}，参与统计 ${formatCount(metricCol.numeric.participatingRows)} 行 —— 整体规模`,
    trace: {
      sheetName,
      metric: metricCol.displayName,
      total: totalText,
      mean: meanText,
      participatingRows: metricCol.numeric.participatingRows,
    },
  });

  // 洞察 3：a 缺失提示 → b 非数值提示 → c 次选维度 → d 不输出
  const insight3 = buildInsight3({
    sheetName,
    sheetIndex,
    dataRowCount,
    columns,
    rows,
    metric,
    metricCol,
    dimensions,
    totalM,
    colByIndex,
  });
  if (insight3) insights.push(insight3);

  // 顺序连续编号 1..n
  insights.forEach((ins, i) => {
    ins.order = (i + 1) as 1 | 2 | 3;
  });

  return { insights, insightStatus: 'ok' };
}

interface Insight3Input {
  sheetName: string;
  sheetIndex: number;
  dataRowCount: number;
  columns: ColumnAnalysis[];
  rows: RowSource;
  metric: MetricSelection;
  metricCol: ColumnAnalysis;
  dimensions: DimensionSelection;
  totalM: Big;
  colByIndex: Map<number, ColumnAnalysis>;
}

function buildInsight3(args: Insight3Input): Insight | null {
  const { sheetName, sheetIndex, dataRowCount, columns, rows, metric, metricCol, dimensions, totalM, colByIndex } = args;
  const orderedCols = [...columns].sort((a, b) => a.index - b.index);

  // a. 缺失率 ≥5%（仅限有数据列，排除命名空列；并列按列顺序靠前）
  let missingCol: ColumnAnalysis | null = null;
  for (const col of orderedCols) {
    if (col.nonEmptyCount < 1 || col.isNamedEmpty) continue;
    if (!isMissingRateAtLeast5(col.missingCount, dataRowCount)) continue;
    if (!missingCol || col.missingCount > missingCol.missingCount) {
      missingCol = col;
    }
  }
  if (missingCol) {
    const k = missingCol.missingCount;
    const n = dataRowCount;
    const p = formatRatioPercent({ numerator: k, denominator: n });
    return {
      kind: 'missing_quality',
      order: 3,
      sheetIndex,
      sheetName,
      text: `[${sheetName}] ${missingCol.displayName}：缺失 ${formatCount(k)} 行，占 ${p}%（总 ${formatCount(n)} 行）—— 数据完整性需关注`,
      trace: {
        sheetName,
        column: missingCol.displayName,
        missingCount: k,
        denominator: n,
        percentage: p,
      },
    };
  }

  // b. 数值列混入非数值 ≥5 个且参与统计行数 >0；取数量最多，并列列顺序靠前
  let mixedCol: ColumnAnalysis | null = null;
  for (const col of orderedCols) {
    if (col.type !== 'numeric' || !col.numeric) continue;
    if (col.numeric.nonNumericCount < 5 || col.numeric.participatingRows <= 0) continue;
    if (!mixedCol || !mixedCol.numeric || col.numeric.nonNumericCount > mixedCol.numeric.nonNumericCount) {
      mixedCol = col;
    }
  }
  if (mixedCol && mixedCol.numeric) {
    const k = mixedCol.numeric.nonNumericCount;
    const examples = mixedCol.numeric.nonNumericExamples.slice(0, 3).join('、');
    return {
      kind: 'non_numeric_quality',
      order: 3,
      sheetIndex,
      sheetName,
      text: `[${sheetName}] ${mixedCol.displayName}：含 ${formatCount(k)} 个非数值内容（如 ${examples}），未计入统计 —— 数据格式需关注`,
      trace: {
        sheetName,
        column: mixedCol.displayName,
        nonNumericCount: k,
        examples: mixedCol.numeric.nonNumericExamples.slice(0, 3),
      },
    };
  }

  // c. 次选维度 D2（同洞察 1 规则与分母）
  if (dimensions.d2 !== null) {
    const d2Col = colByIndex.get(dimensions.d2);
    if (d2Col) {
      const best = computeBestGroup(rows, dataRowCount, dimensions.d2, metric.columnIndex);
      if (best) {
        const { text, percentage } = buildGroupInsightText(sheetName, d2Col, metricCol, best, totalM);
        return {
          kind: 'secondary_group',
          order: 3,
          sheetIndex,
          sheetName,
          text,
          trace: {
            sheetName,
            dimension: d2Col.displayName,
            dimensionValue: best.groupValue,
            metric: metricCol.displayName,
            groupSum: formatNumber(best.groupSum),
            totalM: formatNumber(totalM),
            percentage,
            emptyDimRowsM: formatNumber(best.emptyDimRowsM),
            groupFirstSeenIndex: best.groupFirstSeenIndex,
          },
        };
      }
    }
  }

  return null;
}

export function insightFallbackText(): string {
  return '未识别到可汇总的数值指标或可分组维度，仅展示概览';
}
