import {
  type ColumnAnalysis,
  type ColumnType,
  type RawColumn,
} from '../types';
import {
  buildNumericStats,
  computeTopValues,
  countCellTypes,
  type TypeCounts,
} from './stats';

/**
 * 列类型推断与列分析构建（data-model.md §4.1、§4.5）。
 */

/** 80% 阈值用精确整数比较：count * 5 >= nonEmpty * 4（恰好 80% 命中） */
export function inferColumnType(counts: TypeCounts): ColumnType {
  if (counts.nonEmpty === 0) return 'empty';
  if (counts.numeric * 5 >= counts.nonEmpty * 4) return 'numeric';
  if (counts.date * 5 >= counts.nonEmpty * 4) return 'date';
  return 'text';
}

export function buildColumnAnalysis(rawCol: RawColumn, dataRowCount: number): ColumnAnalysis {
  const counts = countCellTypes(rawCol.cells);
  const type = inferColumnType(counts);
  const nonEmptyCount = counts.nonEmpty;
  const missingCount = dataRowCount - nonEmptyCount;
  const missingRate = dataRowCount > 0 ? { numerator: missingCount, denominator: dataRowCount } : null;
  const isNamedEmpty = nonEmptyCount === 0;

  let numeric = null;
  let topValues = null;
  let uniqueCount = 0;
  if (type === 'numeric') {
    numeric = buildNumericStats(rawCol.cells, counts);
  } else if (type === 'text') {
    const result = computeTopValues(rawCol.cells, nonEmptyCount);
    topValues = result.topValues;
    uniqueCount = result.uniqueCount;
  }

  return {
    index: rawCol.index,
    excelLetter: rawCol.excelLetter,
    name: rawCol.name,
    displayName: rawCol.name,
    type,
    isNamedEmpty,
    nonEmptyCount,
    missingCount,
    missingRate,
    numeric,
    topValues,
    uniqueCount,
  };
}

/**
 * 重复列名消歧（P2-4）：
 * - 同 Sheet 内唯一的名称 → displayName = name；
 * - 出现 ≥2 次（区分大小写精确匹配）→ 全部追加 `（{excelLetter}列）`；
 * - 占位列 `列{excelLetter}` 天然唯一，不追加后缀。
 */
export function assignDisplayNames(columns: ColumnAnalysis[]): ColumnAnalysis[] {
  const counts = new Map<string, number>();
  for (const col of columns) {
    counts.set(col.name, (counts.get(col.name) ?? 0) + 1);
  }
  return columns.map((col) => {
    const duplicated = (counts.get(col.name) ?? 0) >= 2;
    const displayName = duplicated ? `${col.name}（${col.excelLetter}列）` : col.name;
    return { ...col, displayName };
  });
}
