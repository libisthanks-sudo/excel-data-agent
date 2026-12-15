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

function getCell(rows: DenseRow[], rowIdx: number, colIdx: number): unknown {
  if (rowIdx < 0 || rowIdx >= rows.length) return undefined;
  const row = rows[rowIdx];
  if (!row) return undefined;
  return row[colIdx];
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

function rowMaxNonEmptyCol(rows: DenseRow[], rowIdx: number): number {
  if (rowIdx < 0 || rowIdx >= rows.length) return -1;
  const row = rows[rowIdx];
  if (!row) return -1;
  for (let c = row.length - 1; c >= 0; c -= 1) {
    if (isNonEmptyCell(row[c])) return c;
  }
  return -1;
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

  // 扫描范围：表头行或数据区存在非空单元格的最右列（0-based）
  let maxCol = rowMaxNonEmptyCol(rows, headerIdx);
  for (const r of dataRowIndices) {
    const mc = rowMaxNonEmptyCol(rows, r);
    if (mc > maxCol) maxCol = mc;
  }
  if (maxCol < 0) return emptySheet(meta);

  const dataRowCount = dataRowIndices.length;
  const headerTexts: string[] = [];
  const headerIsPlaceholder: boolean[] = [];
  for (let c = 0; c <= maxCol; c += 1) {
    const headerText = cellDisplayText(getCell(rows, headerIdx, c));
    headerTexts.push(headerText);
    headerIsPlaceholder.push(false);
  }

  interface TempCol {
    kinds: Uint8Array;
    nums: Float64Array;
    texts: (string | null)[];
    hasData: boolean;
  }
  const tempCols: TempCol[] = [];
  for (let c = 0; c <= maxCol; c += 1) {
    tempCols.push({
      kinds: new Uint8Array(dataRowCount),
      nums: new Float64Array(dataRowCount),
      texts: new Array<string | null>(dataRowCount).fill(null),
      hasData: false,
    });
  }

  let actualCellCount = 0;
  // 表头行非空计数
  if (headerIdx >= 0) actualCellCount += rowNonEmptyCount(rows, headerIdx);

  for (let i = 0; i < dataRowCount; i += 1) {
    const r = dataRowIndices[i];
    const row = rows[r] ?? [];
    for (let c = 0; c <= maxCol; c += 1) {
      const cell = row[c];
      if (!isNonEmptyCell(cell)) continue;
      actualCellCount += 1;
      const classified = classifyCell(cell);
      if (classified.kind === 'empty') continue;
      const tmp = tempCols[c];
      tmp.hasData = true;
      tmp.kinds[i] = kindToCode(classified);
      if (classified.kind === 'numeric') {
        if (classified.numberValue !== undefined) {
          tmp.nums[i] = classified.numberValue;
        } else {
          tmp.texts[i] = classified.value;
        }
      } else if (classified.kind === 'text') {
        tmp.texts[i] = classified.value;
      } else if (classified.kind === 'date') {
        tmp.texts[i] = classified.value;
      }
    }
  }

  const columns: RawColumn[] = [];
  const warnings: Warning[] = [];
  let skippedUnnamedEmptyCols = 0;
  for (let c = 0; c <= maxCol; c += 1) {
    const headerText = headerTexts[c];
    const tmp = tempCols[c];
    const letter = excelColumnLetter(c);
    if (headerText !== '') {
      const index = columns.length;
      const cells: ColumnCells = { kinds: tmp.kinds, nums: tmp.nums, texts: tmp.texts };
      columns.push({ index, excelLetter: letter, name: headerText, isPlaceholder: false, cells });
    } else if (tmp.hasData) {
      const index = columns.length;
      const placeholderName = `列${letter}`;
      const cells: ColumnCells = { kinds: tmp.kinds, nums: tmp.nums, texts: tmp.texts };
      columns.push({ index, excelLetter: letter, name: placeholderName, isPlaceholder: true, cells });
      warnings.push({
        code: 'PLACEHOLDER_COLUMN',
        columnIndex: index,
        message: WARNING_TEXT.PLACEHOLDER_COLUMN(letter, placeholderName),
        meta: { columnIndex: index, excelLetter: letter, name: placeholderName },
      });
    } else {
      skippedUnnamedEmptyCols += 1;
    }
  }

  // 表头异常三条件（对当前生效表头行 h 与 h+1 判断）
  const nonEmptyH = rowNonEmptyCount(rows, headerIdx);
  const nonEmptyNext = rowNonEmptyCount(rows, headerIdx + 1);
  let numericH = 0;
  for (let c = 0; c <= maxCol; c += 1) {
    if (classifyCell(getCell(rows, headerIdx, c)).kind === 'numeric') numericH += 1;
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
