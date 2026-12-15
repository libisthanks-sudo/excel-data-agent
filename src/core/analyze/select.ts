import type { ColumnAnalysis, DimensionSelection, MetricSelection } from '../types';

/**
 * 指标列 M 与维度列 D1/D2 选择（data-model.md §4.2、§4.3）。
 * 规则集中在本模块，禁止散落。
 */

function normalizeName(name: string): string {
  return name.trim();
}

/** 指标列排除项（先于关键词匹配）：比率/单价/成本/标识型 */
export function isExcludedMetricName(name: string): boolean {
  const n = normalizeName(name);
  if (['率', '占比', '百分比', '比例'].some((k) => n.includes(k))) return true;
  if (['单价', '价格', '均价'].some((k) => n.includes(k))) return true;
  if (['成本', '费用'].some((k) => n.includes(k))) return true;
  if (['日期', '时间', '编号', '序号'].some((k) => n.includes(k))) return true;
  // ASCII 词匹配 id
  if (/(?:^|[^a-z])id(?:[^a-z]|$)/i.test(n)) return true;
  const compact = n.replace(/\s+/g, '').toLowerCase();
  const exactSet = new Set(['年', '月', '日', '年份', '月份', '日期', '时间', '编号', '序号', 'id']);
  if (exactSet.has(compact)) return true;
  if (/^\d{4}年?$/.test(compact)) return true;
  return false;
}

const METRIC_KEYWORD_GROUPS: readonly [1 | 2 | 3, readonly string[]][] = [
  [1, ['销售额', '金额', '收入', '营收']],
  [2, ['利润', '毛利']],
  [3, ['销量', '数量']],
];

export function selectMetric(columns: ColumnAnalysis[]): MetricSelection | null {
  const numericCols = columns
    .filter((c) => c.type === 'numeric' && c.numeric !== null && !isExcludedMetricName(c.name))
    .sort((a, b) => a.index - b.index);
  if (numericCols.length === 0) return null;

  let chosen: ColumnAnalysis | null = null;
  let keywordGroup: 1 | 2 | 3 | null = null;
  let reason: 'keyword' | 'fallback' = 'keyword';
  for (const [group, keywords] of METRIC_KEYWORD_GROUPS) {
    const hit = numericCols.find((c) => keywords.some((k) => normalizeName(c.name).includes(k)));
    if (hit) {
      chosen = hit;
      keywordGroup = group;
      reason = 'keyword';
      break;
    }
  }
  if (!chosen) {
    // 回退：未排除数值列中 nonEmptyCount 最大者，并列取列顺序靠前
    for (const col of numericCols) {
      if (!chosen || col.nonEmptyCount > chosen.nonEmptyCount) chosen = col;
    }
    reason = 'fallback';
    keywordGroup = null;
  }
  if (!chosen) return null;
  if (!chosen.numeric || chosen.numeric.participatingRows === 0) return null;
  return {
    columnIndex: chosen.index,
    columnName: chosen.name,
    displayName: chosen.displayName,
    reason,
    keywordGroup,
  };
}

const DIMENSION_EXCLUDED_KEYWORDS = ['日期', '时间', '编号', 'id', '序号', '年', '月', '日'];
/** P3-2：ASCII 词边界匹配 id（与指标排除口径一致），避免误排除 Paid/Valid/Video/Provider 等 */
const ID_TOKEN = /(?:^|[^a-z])id(?:[^a-z]|$)/i;

function isExcludedDimensionName(name: string): boolean {
  const n = normalizeName(name);
  return DIMENSION_EXCLUDED_KEYWORDS.some((k) => (k === 'id' ? ID_TOKEN.test(n) : n.includes(k)));
}

const DIMENSION_KEYWORD_GROUPS: readonly [1 | 2 | 3, readonly string[]][] = [
  [1, ['区域', '地区', '省份', '城市']],
  [2, ['品类', '类别', '产品', '系列']],
  [3, ['门店', '店铺', '渠道', '部门', '客户', '负责人', '行业']],
];

export function selectDimensions(columns: ColumnAnalysis[]): DimensionSelection {
  const orderedColumns = [...columns].sort((a, b) => a.index - b.index);
  const candidates = orderedColumns.filter(
    (c) =>
      c.type === 'text' &&
      c.nonEmptyCount >= 1 &&
      c.uniqueCount >= 2 &&
      c.uniqueCount <= 50 &&
      c.uniqueCount !== c.nonEmptyCount &&
      !isExcludedDimensionName(c.name),
  );
  if (candidates.length === 0) {
    return { candidates: [], d1: null, d2: null, reason: 'none' };
  }

  const assigned = new Set<number>();
  const ordered: ColumnAnalysis[] = [];
  let anyKeyword = false;
  for (const [, keywords] of DIMENSION_KEYWORD_GROUPS) {
    for (const col of candidates) {
      if (assigned.has(col.index)) continue;
      if (keywords.some((k) => normalizeName(col.name).includes(k))) {
        assigned.add(col.index);
        ordered.push(col);
        anyKeyword = true;
      }
    }
  }
  for (const col of candidates) {
    if (!assigned.has(col.index)) ordered.push(col);
  }

  return {
    candidates: candidates.map((c) => c.index),
    d1: ordered[0] ? ordered[0].index : null,
    d2: ordered[1] ? ordered[1].index : null,
    reason: anyKeyword ? 'keyword' : 'fallback',
  };
}
