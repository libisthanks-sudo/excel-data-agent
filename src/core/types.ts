/**
 * 数据模型与类型契约（单一事实源见 design/data-model.md）。
 * 所有统计值以规范十进制字符串跨层/跨 Worker 传递；比例使用整数比 Ratio。
 */

export type ColumnType = 'numeric' | 'date' | 'text' | 'empty';

/** 精确比例：numerator / denominator（整数计数；denominator 恒 > 0） */
export interface Ratio {
  numerator: number;
  denominator: number;
}

export type ErrorCode =
  | 'UNSUPPORTED_FILE_TYPE'
  | 'FILE_TOO_LARGE'
  | 'ENCRYPTED_FILE'
  | 'CORRUPT_FILE'
  | 'EMPTY_WORKBOOK'
  | 'FILE_TOO_COMPLEX'
  | 'TIMEOUT'
  | 'WORKER_FAILED'
  | 'INTERNAL_ERROR';

export interface SerializedError {
  code: ErrorCode;
  message: string;
  /** 仅开发/测试使用，不直接展示 */
  detail?: string;
}

export interface NumericStats {
  sum: string;
  mean: string;
  min: string;
  max: string;
  participatingRows: number;
  nonNumericCount: number;
  nonNumericExamples: string[];
}

export interface TopValue {
  value: string;
  count: number;
  ratio: Ratio;
}

export interface ColumnAnalysis {
  index: number;
  excelLetter: string;
  name: string;
  displayName: string;
  type: ColumnType;
  isNamedEmpty: boolean;
  nonEmptyCount: number;
  missingCount: number;
  missingRate: Ratio | null;
  numeric: NumericStats | null;
  topValues: TopValue[] | null;
  /** 非空取值去重后的数量（维度候选判定用；text 列为精确值，其它列仅供内部/测试） */
  uniqueCount: number;
}

export interface MetricSelection {
  columnIndex: number;
  columnName: string;
  displayName: string;
  reason: 'keyword' | 'fallback';
  keywordGroup: 1 | 2 | 3 | null;
}

export interface DimensionSelection {
  /** 候选列索引（列顺序） */
  candidates: number[];
  d1: number | null;
  d2: number | null;
  reason: 'keyword' | 'fallback' | 'none';
}

export type WarningCode =
  | 'HEADER_ANOMALY'
  | 'MERGED_HEADER_UNSUPPORTED'
  | 'MIXED_NON_NUMERIC'
  | 'MISSING_RATE_HIGH'
  | 'EMPTY_COLUMN'
  | 'PLACEHOLDER_COLUMN';

export interface Warning {
  code: WarningCode;
  columnIndex?: number;
  message: string;
  meta?: Record<string, string | number>;
}

export type InsightKind =
  | 'best_group'
  | 'overall_scale'
  | 'missing_quality'
  | 'non_numeric_quality'
  | 'secondary_group'
  | 'category_distribution';

export interface Insight {
  kind: InsightKind;
  order: 1 | 2 | 3;
  sheetIndex: number;
  sheetName: string;
  text: string;
  trace: Record<string, string | number | string[]>;
}

export interface SheetAnalysis {
  sheetIndex: number;
  name: string;
  status: 'has_data' | 'no_data';
  headerRow: number;
  dataRowCount: number;
  skippedEmptyRows: number;
  skippedUnnamedEmptyCols: number;
  columns: ColumnAnalysis[];
  metric: MetricSelection | null;
  dimensions: DimensionSelection;
  warnings: Warning[];
  insights: Insight[];
  insightStatus: 'ok' | 'no_metric_no_dimension' | 'no_data';
}

export interface WorkbookAnalysis {
  fileName: string;
  fileSize: number;
  sheetCount: number;
  sheets: SheetAnalysis[];
}

/** 解析层：紧凑列存储。kinds 与 nums/texts 按下标对齐（有效数据行顺序）。 */
export const CELL_EMPTY = 0;
export const CELL_NUM_NUMBER = 1;
export const CELL_NUM_STRING = 2;
export const CELL_DATE = 3;
export const CELL_TEXT = 4;

export interface ColumnCells {
  kinds: Uint8Array;
  /** CELL_NUM_NUMBER 时有效（SheetJS 数值单元格原始 number） */
  nums: Float64Array;
  /** CELL_NUM_STRING：规范十进制字符串；CELL_TEXT：trim 后文本；CELL_DATE：展示文本；其余 null */
  texts: (string | null)[];
}

export interface RawColumn {
  index: number;
  excelLetter: string;
  name: string;
  isPlaceholder: boolean;
  cells: ColumnCells;
}

export interface RawSheet {
  sheetIndex: number;
  name: string;
  headerRow: number;
  status: 'has_data' | 'no_data';
  dataRowCount: number;
  skippedEmptyRows: number;
  skippedUnnamedEmptyCols: number;
  columns: RawColumn[];
  /** 解析阶段可确定的警示（表头异常/合并表头/占位列） */
  warnings: Warning[];
  /** 实际扫描到的非空单元格数（解析后兜底计数） */
  actualCellCount: number;
}

/** 洞察计算所需的最小行级访问接口（避免在内存中保留完整行对象） */
export interface RowSource {
  rowCount: number;
  /** 返回该行该列的有效数值（规范十进制字符串），空/非数值返回 null */
  getNumeric(row: number, columnIndex: number): string | null;
  /** 返回该行该列的 trim 后非空文本，空值返回 null */
  getText(row: number, columnIndex: number): string | null;
}

export interface ParsedWorkbook {
  fileName: string;
  fileSize: number;
  sheets: RawSheet[];
}

/** 工作簿读取阶段的中间对象（guard → SheetJS 读取 → 逐 Sheet 提取后释放） */
export interface LoadedWorkbook {
  sheetNames: string[];
  getSheet(name: string): unknown;
  releaseSheet(name: string): void;
}

/** 主线程 → Worker 请求 */
export interface AnalyzeRequest {
  type: 'ANALYZE';
  runId: string;
  file: File;
  options: {
    headerRow: number;
  };
}

export interface PipelineTimings {
  /** File.arrayBuffer() 耗时 */
  arrayBufferMs: number;
  /** 魔数/加密/解析前护栏耗时 */
  guardMs: number;
  /** SheetJS XLSX.read 耗时（不含 arrayBuffer 与 guard） */
  xlsxReadMs: number;
  /** 各 Sheet 提取/分类/类型/统计耗时累计 */
  parseSheetsMs: number;
  /** 概览组装耗时 */
  overviewMs: number;
  /** M/D 选择与洞察生成耗时 */
  insightsMs: number;
}

export type WorkerEvent =
  | {
      runId: string;
      type: 'PHASE';
      phase: 'read' | 'parse_sheet' | 'overview' | 'insights';
      status: 'start' | 'end';
      sheetIndex?: number;
      sheetCount?: number;
      sheetName?: string;
    }
  | {
      runId: string;
      type: 'RESULT';
      analysis: WorkbookAnalysis;
      elapsedMs: number;
      timings: PipelineTimings;
    }
  | {
      runId: string;
      type: 'ERROR';
      error: SerializedError;
    };

/** 上传前校验上限：20 MiB（A1 默认口径） */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** 硬超时：90 s（仅中止阈值，不是 SLA 余量） */
export const TIMEOUT_MS = 90_000;
export const MAX_HEADER_ROW = 10;
