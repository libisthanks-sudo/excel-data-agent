import { WARNING_TEXT } from '../../copy/zh-CN';
import { AppError } from '../errors';
import { formatRatioPercent } from '../format/numbers';
import { MAX_ESTIMATED_CELLS } from '../parse/guard';
import {
  type ColumnAnalysis,
  type ParsedWorkbook,
  type RawSheet,
  type SheetAnalysis,
  type Warning,
  type WorkbookAnalysis,
} from '../types';
import { assignDisplayNames, buildColumnAnalysis } from './infer';
import { createRowSource, generateInsights } from './insights';
import { selectDimensions, selectMetric } from './select';
import { isMissingRateOver30 } from './stats';

/**
 * Sheet 级分析编排：列统计 → 显示名消歧 → 警示 → M/D 选择 → 洞察。
 * parse_sheet 阶段先调用 buildSheetColumns（列统计/警示），insights 阶段再完成选择与洞察。
 */

export interface SheetColumnsResult {
  columns: ColumnAnalysis[];
  warnings: Warning[];
}

export function buildSheetColumns(raw: RawSheet): SheetColumnsResult {
  const built = raw.columns.map((rawCol) => buildColumnAnalysis(rawCol, raw.dataRowCount));
  const columns = assignDisplayNames(built);
  const warnings: Warning[] = [...raw.warnings];

  for (const col of columns) {
    if (col.isNamedEmpty) {
      warnings.push({
        code: 'EMPTY_COLUMN',
        columnIndex: col.index,
        message: WARNING_TEXT.EMPTY_COLUMN(col.displayName),
        meta: { columnIndex: col.index, name: col.displayName },
      });
      continue;
    }
    if (col.missingRate && isMissingRateOver30(col.missingCount, raw.dataRowCount)) {
      const percent = formatRatioPercent(col.missingRate);
      warnings.push({
        code: 'MISSING_RATE_HIGH',
        columnIndex: col.index,
        message: WARNING_TEXT.MISSING_RATE_HIGH(col.displayName, percent),
        meta: { columnIndex: col.index, name: col.displayName, missingCount: col.missingCount, percent },
      });
    }
    if (col.type === 'numeric' && col.numeric && col.numeric.nonNumericCount > 0) {
      const examples = col.numeric.nonNumericExamples;
      warnings.push({
        code: 'MIXED_NON_NUMERIC',
        columnIndex: col.index,
        message: WARNING_TEXT.MIXED_NON_NUMERIC(col.displayName, col.numeric.nonNumericCount, examples.join('、')),
        meta: { columnIndex: col.index, name: col.displayName, nonNumericCount: col.numeric.nonNumericCount },
      });
    }
  }
  return { columns, warnings };
}

function noDataAnalysis(raw: RawSheet): SheetAnalysis {
  return {
    sheetIndex: raw.sheetIndex,
    name: raw.name,
    status: 'no_data',
    headerRow: raw.headerRow,
    dataRowCount: 0,
    skippedEmptyRows: 0,
    skippedUnnamedEmptyCols: 0,
    columns: [],
    metric: null,
    dimensions: { candidates: [], d1: null, d2: null, reason: 'none' },
    warnings: [],
    insights: [],
    insightStatus: 'no_data',
  };
}

/** 由解析后的 RawSheet 生成完整 SheetAnalysis（含洞察） */
export function analyzeRawSheet(raw: RawSheet): SheetAnalysis {
  if (raw.status === 'no_data') return noDataAnalysis(raw);
  const { columns, warnings } = buildSheetColumns(raw);
  const metric = selectMetric(columns);
  const dimensions = selectDimensions(columns);
  const rows = createRowSource(raw);
  const { insights, insightStatus } = generateInsights({
    sheetName: raw.name,
    sheetIndex: raw.sheetIndex,
    dataRowCount: raw.dataRowCount,
    headerRow: raw.headerRow,
    status: raw.status,
    columns,
    rows,
    metric,
    dimensions,
  });
  return {
    sheetIndex: raw.sheetIndex,
    name: raw.name,
    status: raw.status,
    headerRow: raw.headerRow,
    dataRowCount: raw.dataRowCount,
    skippedEmptyRows: raw.skippedEmptyRows,
    skippedUnnamedEmptyCols: raw.skippedUnnamedEmptyCols,
    columns,
    metric,
    dimensions,
    warnings,
    insights,
    insightStatus,
  };
}

/** 解析后兜底：总实际单元格数超限 → FILE_TOO_COMPLEX（正常应由解析前护栏拦截） */
export function assertActualCellBudget(rawSheets: RawSheet[]): void {
  let total = 0;
  for (const raw of rawSheets) {
    total += raw.actualCellCount;
    if (total > MAX_ESTIMATED_CELLS) {
      throw new AppError('FILE_TOO_COMPLEX', `Actual cells ${total} exceeds limit ${MAX_ESTIMATED_CELLS}`);
    }
  }
}

export function analyzeWorkbook(
  parsed: ParsedWorkbook,
  _options?: { headerRow?: number },
): WorkbookAnalysis {
  assertActualCellBudget(parsed.sheets);
  const sheets = parsed.sheets.map((raw) => analyzeRawSheet(raw));
  return {
    fileName: parsed.fileName,
    fileSize: parsed.fileSize,
    sheetCount: sheets.length,
    sheets,
  };
}
