import { WARNING_TEXT } from '../../copy/zh-CN';
import {
  type ColumnCells,
  type RawColumn,
  type RawSheet,
  type Warning,
} from '../types';
import {
  cellDisplayText,
  classifyCell,
  excelColumnLetter,
  isNonEmptyCell,
  kindToCode,
} from './cells';

/**
 * 表头行、扫描范围（AC16 方案 B）、空行/空列与单元格分类（data-model.md §3.3）。
 */

export interface SheetMeta {
  sheetIndex: number;
  name: string;
  headerRow: number;
}

type DenseRow = unknown[] | undefined;

/** 读取工作表为二维数组（优先 dense !data；非 dense 的小表（测试）按 !ref 转换） */
export function getDenseRows(ws: any): DenseRow[] {
  if (Array.isArray(ws?.['!data'])) return ws['!data'] as DenseRow[];
  const rows: DenseRow[] = [];
  const ref: string | undefined = ws?.['!ref'];
  if (!ref) return rows;
  for (const key of Object.keys(ws ?? {})) {
    if (key.startsWith('!')) continue;
    const cell = ws[key];
    if (!isNonEmptyCell(cell)) continue;
    // 解析 A1 引用（避免依赖 SheetJS 内部实现）
    const m = /^([A-Z]+)(\d+)$/i.exec(key);
    if (!m) continue;
    let col = 0;
    for (const ch of m[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
    col -= 1;
    const rowIdx = Number(m[2]) - 1;
    if (!rows[rowIdx]) rows[rowIdx] = [];
    rows[rowIdx]![col] = cell;
  }
  return rows;
}

function rowNonEmptyCount(rows: DenseRow[], rowIdx: number): number {
  if (rowIdx < 0 || rowIdx >= rows.length) return 0;
  const row = rows[rowIdx];
  if (!row) return 0;
  let count = 0;
  for (let c = 0; c < row.length; c += 1) {
    if (isNonEmptyCell(row[c])) count += 1;
  }
  return count;
}

function rowHasData(rows: DenseRow[], rowIdx: number): boolean {
  if (rowIdx < 0 || rowIdx >= rows.length) return false;
  const row = rows[rowIdx];
  if (!row) return false;
  for (let c = 0; c < row.length; c += 1) {
    if (isNonEmptyCell(row[c])) return true;
  }
  return false;
}

function emptySheet(meta: SheetMeta): RawSheet {
  return {
    sheetIndex: meta.sheetIndex,
    name: meta.name,
    headerRow: meta.headerRow,
    status: 'no_data',
    dataRowCount: 0,
    skippedEmptyRows: 0,
    skippedUnnamedEmptyCols: 0,
    columns: [],
    warnings: [],
    actualCellCount: 0,
  };
}

export function extractSheet(ws: any, meta: SheetMeta): RawSheet {
  const rows = getDenseRows(ws);
  const headerIdx = meta.headerRow - 1;

  // 最后一个包含任意非空单元格的行（0-based）
  let maxRowIdx = -1;
  for (let r = rows.length - 1; r >= 0; r -= 1) {
    if (rowHasData(rows, r)) {
      maxRowIdx = r;
      break;
    }
  }

  // 数据区：headerRow+1（1-based）到最后一个非空行
  const dataRowIndices: number[] = [];
  let skippedEmptyRows = 0;
  if (maxRowIdx >= meta.headerRow) {
    for (let r = meta.headerRow; r <= maxRowIdx; r += 1) {
      if (rowHasData(rows, r)) dataRowIndices.push(r);
      else skippedEmptyRows += 1;
    }
  }
  if (dataRowIndices.length === 0) {
    return emptySheet(meta);
  }

  // 表头行非空单元格列名（只记录实际出现的列）
  const headerTextMap = new Map<number, string>();
  const headerRow = rows[headerIdx];
  if (headerRow) {
    for (let c = 0; c < headerRow.length; c += 1) {
      if (!isNonEmptyCell(headerRow[c])) continue;
      const text = cellDisplayText(headerRow[c]);
      if (text !== '') headerTextMap.set(c, text);
    }
  }

  // BIGDATA-3：先收集数据区实际出现非空单元格的列，只对实际列分配列存储（不按 0..maxCol 全列预分配）。
  // 允许的包围盒（maxCol×maxRow≤6,000,000）由解析前护栏保证，这里额外避免为连续空列分配 O(rows) 缓冲。
  const dataCols = new Set<number>();
  let maxCol = -1;
  for (const c of headerTextMap.keys()) if (c > maxCol) maxCol = c;
  let actualCellCount = 0;
  if (headerIdx >= 0) actualCellCount += rowNonEmptyCount(rows, headerIdx);
  for (const r of dataRowIndices) {
    const row = rows[r];
    if (!row) continue;
    for (let c = 0; c < row.length; c += 1) {
      if (isNonEmptyCell(row[c])) {
        actualCellCount += 1;
        dataCols.add(c);
        if (c > maxCol) maxCol = c;
      }
    }
  }
  if (maxCol < 0) return emptySheet(meta);

  const dataRowCount = dataRowIndices.length;
  // 纳入列 = 有列名的列 ∪ 有数据的列（按原始列顺序排序）
  const includedCols = [...new Set<number>([...headerTextMap.keys(), ...dataCols])].sort((a, b) => a - b);

  interface MutableCol {
    kinds: Uint8Array;
    nums: Float64Array;
    texts: (string | null)[];
    hasData: boolean;
  }
  const mutableByCol = new Map<number, MutableCol>();
  for (const c of includedCols) {
    if (dataCols.has(c)) {
      mutableByCol.set(c, {
        kinds: new Uint8Array(dataRowCount),
        nums: new Float64Array(dataRowCount),
        texts: new Array<string | null>(dataRowCount).fill(null),
        hasData: true,
      });
    }
  }

  // 单次遍历数据区填充实际列存储
  for (let i = 0; i < dataRowCount; i += 1) {
    const r = dataRowIndices[i];
    const row = rows[r];
    if (!row) continue;
    for (let c = 0; c < row.length; c += 1) {
      const cell = row[c];
      if (!isNonEmptyCell(cell)) continue;
      const target = mutableByCol.get(c);
      if (!target) continue;
      const classified = classifyCell(cell);
      if (classified.kind === 'empty') continue;
      target.kinds[i] = kindToCode(classified);
      if (classified.kind === 'numeric') {
        if (classified.numberValue !== undefined) {
          target.nums[i] = classified.numberValue;
        } else {
          target.texts[i] = classified.value;
        }
      } else if (classified.kind === 'text') {
        target.texts[i] = classified.value;
      } else if (classified.kind === 'date') {
        target.texts[i] = classified.value;
      }
    }
  }

  const columns: RawColumn[] = [];
  const warnings: Warning[] = [];
  for (const c of includedCols) {
    const headerText = headerTextMap.get(c) ?? '';
    const letter = excelColumnLetter(c);
    const mutable = mutableByCol.get(c);
    const cells: ColumnCells = mutable
      ? { kinds: mutable.kinds, nums: mutable.nums, texts: mutable.texts }
      : { kinds: new Uint8Array(0), nums: new Float64Array(0), texts: [] };
    if (headerText !== '') {
      const index = columns.length;
      columns.push({ index, excelLetter: letter, name: headerText, isPlaceholder: false, cells });
    } else {
      // 无列名但有数据 → 占位列
      const index = columns.length;
      const placeholderName = `列${letter}`;
      columns.push({ index, excelLetter: letter, name: placeholderName, isPlaceholder: true, cells });
      warnings.push({
        code: 'PLACEHOLDER_COLUMN',
        columnIndex: index,
        message: WARNING_TEXT.PLACEHOLDER_COLUMN(letter, placeholderName),
        meta: { columnIndex: index, excelLetter: letter, name: placeholderName },
      });
    }
  }

  // 扫描范围内无列名且无数据的空列数量（0..maxCol 中未纳入的列，按数量计算，不逐列分配）
  const skippedUnnamedEmptyCols = Math.max(0, maxCol + 1 - columns.length);

  // 表头异常三条件（对当前生效表头行 h 与 h+1 判断）
  const nonEmptyH = rowNonEmptyCount(rows, headerIdx);
  const nonEmptyNext = rowNonEmptyCount(rows, headerIdx + 1);
  let numericH = 0;
  if (headerRow) {
    for (let c = 0; c < headerRow.length; c += 1) {
      if (classifyCell(headerRow[c]).kind === 'numeric') numericH += 1;
    }
  }
  const conditions: string[] = [];
  if (nonEmptyH === 1) conditions.push('1');
  if (nonEmptyH > 0 && numericH * 2 >= nonEmptyH) conditions.push('2');
  if (nonEmptyNext > 0 && nonEmptyH * 2 <= nonEmptyNext) conditions.push('3');
  if (conditions.length > 0) {
    const condText = conditions.join('、');
    warnings.push({
      code: 'HEADER_ANOMALY',
      message: WARNING_TEXT.HEADER_ANOMALY(meta.headerRow, condText),
      meta: { headerRow: meta.headerRow, conditions: condText },
    });
  }

  // 多级合并表头：存在跨 ≥2 行的合并区域且覆盖当前表头行或表头行上方 1–10 行
  const merges = Array.isArray(ws?.['!merges']) ? (ws['!merges'] as Array<{ s: { r: number; c: number }; e: { r: number; c: number } }>) : [];
  const mergeWindowStart = Math.max(0, headerIdx - 10);
  const hasMultiRowMerge = merges.some(
    (m) => m && m.e && m.s && m.e.r > m.s.r && m.s.r <= headerIdx && m.e.r >= mergeWindowStart,
  );
  if (hasMultiRowMerge) {
    warnings.push({
      code: 'MERGED_HEADER_UNSUPPORTED',
      message: WARNING_TEXT.MERGED_HEADER_UNSUPPORTED,
      meta: { headerRow: meta.headerRow },
    });
  }

  return {
    sheetIndex: meta.sheetIndex,
    name: meta.name,
    headerRow: meta.headerRow,
    status: 'has_data',
    dataRowCount,
    skippedEmptyRows,
    skippedUnnamedEmptyCols,
    columns,
    warnings,
    actualCellCount,
  };
}
