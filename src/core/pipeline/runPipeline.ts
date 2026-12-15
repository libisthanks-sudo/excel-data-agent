import { AppError } from '../errors';
import { buildSheetColumns } from '../analyze/analyzeWorkbook';
import { createRowSource, generateInsights } from '../analyze/insights';
import { selectDimensions, selectMetric } from '../analyze/select';
import { MAX_ESTIMATED_CELLS, guardWorkbook } from '../parse/guard';
import { extractSheet } from '../parse/sheet';
import { openWorkbook } from '../parse/workbook';
import type {
  ColumnAnalysis,
  PipelineTimings,
  RawSheet,
  SheetAnalysis,
  Warning,
  WorkbookAnalysis,
} from '../types';
import type { PhasePayload } from './protocol';

/**
 * Worker 内管线编排：阶段事件与 timings 采集（api.md §2.2）。
 * 顺序固定：read → parse_sheet × y → overview → insights → RESULT/ERROR。
 */

export interface PipelineInput {
  bytes: Uint8Array;
  fileName: string;
  fileSize: number;
  headerRow: number;
  /** 主线程等待 arrayBuffer 读取的耗时（由 Worker 入口测量后传入） */
  arrayBufferMs: number;
  emit: (ev: PhasePayload) => void;
  now?: () => number;
  yieldToEventLoop?: () => Promise<void>;
}

export interface PipelineOutput {
  analysis: WorkbookAnalysis;
  elapsedMs: number;
  timings: PipelineTimings;
}

const defaultYield = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

interface SheetIntermediate {
  raw: RawSheet;
  columns: ColumnAnalysis[];
  warnings: Warning[];
}

export async function runPipeline(input: PipelineInput): Promise<PipelineOutput> {
  const now = input.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const yieldFn = input.yieldToEventLoop ?? defaultYield;
  const tStart = now();

  const timings: PipelineTimings = {
    arrayBufferMs: input.arrayBufferMs,
    guardMs: 0,
    xlsxReadMs: 0,
    parseSheetsMs: 0,
    overviewMs: 0,
    insightsMs: 0,
  };

  // 1. read：guard 必须先于 XLSX.read
  input.emit({ phase: 'read', status: 'start' });
  let t = now();
  guardWorkbook(input.bytes);
  timings.guardMs = now() - t;

  t = now();
  const loaded = openWorkbook(input.bytes);
  timings.xlsxReadMs = now() - t;
  input.emit({ phase: 'read', status: 'end' });

  const sheetNames = loaded.sheetNames;
  const sheetCount = sheetNames.length;
  const intermediates: SheetIntermediate[] = [];
  let actualCells = 0;

  // 2. parse_sheet：逐 Sheet 提取、释放原始引用、列统计
  for (let i = 0; i < sheetCount; i += 1) {
    const sheetName = sheetNames[i];
    input.emit({ phase: 'parse_sheet', status: 'start', sheetIndex: i, sheetCount, sheetName });
    await yieldFn();
    t = now();
    const ws = loaded.getSheet(sheetName);
    const raw = extractSheet(ws, { sheetIndex: i, name: sheetName, headerRow: input.headerRow });
    loaded.releaseSheet(sheetName);
    actualCells += raw.actualCellCount;
    if (actualCells > MAX_ESTIMATED_CELLS) {
      throw new AppError('FILE_TOO_COMPLEX', `Actual cells ${actualCells} exceeds limit`);
    }
    let columns: ColumnAnalysis[] = [];
    let warnings: Warning[] = [];
    if (raw.status === 'has_data') {
      const res = buildSheetColumns(raw);
      columns = res.columns;
      warnings = res.warnings;
    }
    intermediates.push({ raw, columns, warnings });
    timings.parseSheetsMs += now() - t;
    input.emit({ phase: 'parse_sheet', status: 'end', sheetIndex: i, sheetCount, sheetName });
    await yieldFn();
  }

  // 3. overview：组装各 Sheet 概览骨架（不含洞察）
  input.emit({ phase: 'overview', status: 'start' });
  t = now();
  const skeletons: Array<Omit<SheetAnalysis, 'insights' | 'insightStatus' | 'metric' | 'dimensions'>> = intermediates.map(
    ({ raw, columns, warnings }) => ({
      sheetIndex: raw.sheetIndex,
      name: raw.name,
      status: raw.status,
      headerRow: raw.headerRow,
      dataRowCount: raw.dataRowCount,
      skippedEmptyRows: raw.skippedEmptyRows,
      skippedUnnamedEmptyCols: raw.skippedUnnamedEmptyCols,
      columns: raw.status === 'no_data' ? [] : columns,
      warnings: raw.status === 'no_data' ? [] : warnings,
    }),
  );
  timings.overviewMs = now() - t;
  input.emit({ phase: 'overview', status: 'end' });

  // 4. insights：M/D 选择与洞察生成
  input.emit({ phase: 'insights', status: 'start' });
  t = now();
  const sheets: SheetAnalysis[] = [];
  for (let i = 0; i < intermediates.length; i += 1) {
    const { raw } = intermediates[i];
    const skeleton = skeletons[i];
    if (raw.status === 'no_data') {
      sheets.push({
        ...skeleton,
        columns: [],
        metric: null,
        dimensions: { candidates: [], d1: null, d2: null, reason: 'none' },
        warnings: [],
        insights: [],
        insightStatus: 'no_data',
      });
      continue;
    }
    const { columns } = intermediates[i];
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
    sheets.push({ ...skeleton, metric, dimensions, insights, insightStatus });
    // 释放该 Sheet 的紧凑单元格引用
    intermediates[i] = { raw: { ...raw, columns: [] }, columns: [], warnings: [] };
  }
  timings.insightsMs = now() - t;
  input.emit({ phase: 'insights', status: 'end' });

  const analysis: WorkbookAnalysis = {
    fileName: input.fileName,
    fileSize: input.fileSize,
    sheetCount: sheets.length,
    sheets,
  };
  return {
    analysis,
    elapsedMs: input.arrayBufferMs + (now() - tStart),
    timings,
  };
}
