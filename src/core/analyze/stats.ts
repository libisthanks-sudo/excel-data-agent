import Big from 'big.js';
import { formatNumber } from '../format/numbers';
import {
  CELL_DATE,
  CELL_EMPTY,
  CELL_NUM_NUMBER,
  CELL_NUM_STRING,
  CELL_TEXT,
  type ColumnCells,
  type NumericStats,
  type Ratio,
  type TopValue,
} from '../types';

/**
 * 列级统计（stats.ts）：
 * 数值累计使用 big.js 十进制精确运算（DP=40、ROUND_HALF_UP）；
 * 若 T7 微基准超门禁，可在本文件内切换列级缩放 BigInt 累加（对外字符串结果不变，见 ADR-003）。
 */

export interface TypeCounts {
  numeric: number;
  date: number;
  text: number;
  nonEmpty: number;
}

export function countCellTypes(cells: ColumnCells): TypeCounts {
  const { kinds } = cells;
  let numeric = 0;
  let date = 0;
  let text = 0;
  for (let i = 0; i < kinds.length; i += 1) {
    const k = kinds[i];
    if (k === CELL_EMPTY) continue;
    if (k === CELL_NUM_NUMBER || k === CELL_NUM_STRING) numeric += 1;
    else if (k === CELL_DATE) date += 1;
    else text += 1;
  }
  return { numeric, date, text, nonEmpty: numeric + date + text };
}

/** 读取第 i 个单元格的数值字符串（仅数值类单元格） */
export function numericValueAt(cells: ColumnCells, i: number): string | null {
  const k = cells.kinds[i];
  if (k === CELL_NUM_NUMBER) return String(cells.nums[i]);
  if (k === CELL_NUM_STRING) return cells.texts[i];
  return null;
}

/** 读取第 i 个单元格的文本表示（任意非空单元格；空值返回 null） */
export function textValueAt(cells: ColumnCells, i: number): string | null {
  const k = cells.kinds[i];
  if (k === CELL_EMPTY) return null;
  if (k === CELL_NUM_NUMBER) return String(cells.nums[i]);
  return cells.texts[i];
}

export interface NumericCore {
  sum: string;
  min: string;
  max: string;
  participatingRows: number;
}

/** 精确十进制累加：sum / min / max（仅有效数值单元格） */
export function computeNumericCore(cells: ColumnCells): NumericCore {
  const { kinds, nums, texts } = cells;
  let sum = new Big(0);
  let min: Big | null = null;
  let max: Big | null = null;
  let count = 0;
  for (let i = 0; i < kinds.length; i += 1) {
    const k = kinds[i];
    let raw: string | null = null;
    if (k === CELL_NUM_NUMBER) raw = String(nums[i]);
    else if (k === CELL_NUM_STRING) raw = texts[i];
    if (raw === null) continue;
    const b = new Big(raw);
    sum = sum.plus(b);
    if (min === null || b.lt(min)) min = b;
    if (max === null || b.gt(max)) max = b;
    count += 1;
  }
  if (count === 0 || min === null || max === null) {
    return { sum: '0', min: '0', max: '0', participatingRows: 0 };
  }
  return { sum: sum.toString(), min: min.toString(), max: max.toString(), participatingRows: count };
}

/** 数值列中前 ≤3 个不同非数值文本（按行序首次出现） */
export function collectNonNumericExamples(cells: ColumnCells, limit = 3): string[] {
  const { kinds, texts } = cells;
  const seen = new Set<string>();
  const examples: string[] = [];
  for (let i = 0; i < kinds.length && examples.length < limit; i += 1) {
    const k = kinds[i];
    if (k === CELL_TEXT || k === CELL_DATE) {
      const text = (texts[i] ?? '').trim();
      if (text !== '' && !seen.has(text)) {
        seen.add(text);
        examples.push(text);
      }
    }
  }
  return examples;
}

/** 构建数值列统计对象（含非数值数量与示例） */
export function buildNumericStats(cells: ColumnCells, counts: TypeCounts): NumericStats {
  const core = computeNumericCore(cells);
  const nonNumericCount = counts.nonEmpty - counts.numeric;
  // 中间计算不提前舍入：mean 保存规范十进制字符串（DP=40 除法结果），展示时再由 formatNumber 保留 2 位
  const mean = core.participatingRows > 0 ? new Big(core.sum).div(core.participatingRows).toString() : '0';
  return {
    sum: core.sum,
    mean,
    min: core.min,
    max: core.max,
    participatingRows: core.participatingRows,
    nonNumericCount,
    nonNumericExamples: collectNonNumericExamples(cells),
  };
}

export interface TopValuesResult {
  topValues: TopValue[];
  uniqueCount: number;
}

interface CountEntry {
  count: number;
  firstIndex: number;
}

/**
 * 文本列 Top 3：按 trim 后完整文本精确匹配计数，次数降序、并列按首次出现顺序，取前 3。
 * ratio 分母 = 该列非空值个数（A4）。
 */
export function computeTopValues(cells: ColumnCells, nonEmptyCount: number): TopValuesResult {
  const counts = new Map<string, CountEntry>();
  const { kinds, nums, texts } = cells;
  for (let i = 0; i < kinds.length; i += 1) {
    const k = kinds[i];
    if (k === CELL_EMPTY) continue;
    let value: string | null;
    if (k === CELL_NUM_NUMBER) value = String(nums[i]);
    else value = texts[i];
    if (value === null || value === '') continue;
    const existing = counts.get(value);
    if (existing) existing.count += 1;
    else counts.set(value, { count: 1, firstIndex: i });
  }
  // 线性扫描维护前 3（避免对超大唯一值集合排序）
  const top: Array<{ value: string; count: number; firstIndex: number }> = [];
  for (const [value, entry] of counts) {
    let insertAt = top.length;
    for (let j = 0; j < top.length; j += 1) {
      if (
        entry.count > top[j].count ||
        (entry.count === top[j].count && entry.firstIndex < top[j].firstIndex)
      ) {
        insertAt = j;
        break;
      }
    }
    if (insertAt < 3) {
      top.splice(insertAt, 0, { value, count: entry.count, firstIndex: entry.firstIndex });
      if (top.length > 3) top.pop();
    }
  }
  const denominator = nonEmptyCount > 0 ? nonEmptyCount : 1;
  const topValues: TopValue[] = top.map((t) => ({
    value: t.value,
    count: t.count,
    ratio: { numerator: t.count, denominator } satisfies Ratio,
  }));
  return { topValues, uniqueCount: counts.size };
}

/** 缺失率是否超过 30%（严格大于，整数交叉相乘） */
export function isMissingRateOver30(missingCount: number, dataRowCount: number): boolean {
  return dataRowCount > 0 && missingCount * 10 > dataRowCount * 3;
}

/** 缺失率是否 ≥ 5%（整数交叉相乘） */
export function isMissingRateAtLeast5(missingCount: number, dataRowCount: number): boolean {
  return dataRowCount > 0 && missingCount * 20 >= dataRowCount;
}

export function formatStatForTest(value: string): string {
  return formatNumber(value);
}
