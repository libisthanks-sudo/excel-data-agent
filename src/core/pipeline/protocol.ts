import type { AnalyzeRequest, PipelineTimings, SerializedError, WorkerEvent } from '../types';
import { MAX_HEADER_ROW } from '../types';

/** Worker 通信协议（api.md §2）常量与类型守卫 */

export type { AnalyzeRequest, WorkerEvent, PipelineTimings, SerializedError };

export interface PhasePayload {
  phase: 'read' | 'parse_sheet' | 'overview' | 'insights';
  status: 'start' | 'end';
  sheetIndex?: number;
  sheetCount?: number;
  sheetName?: string;
}

/** Worker onmessage 白名单校验：只接受合法 ANALYZE 请求，非法 headerRow 归一 */
export function parseAnalyzeRequest(data: unknown): { runId: string; file: File; headerRow: number } | null {
  if (!data || typeof data !== 'object') return null;
  const req = data as Partial<AnalyzeRequest>;
  if (req.type !== 'ANALYZE') return null;
  if (typeof req.runId !== 'string' || req.runId === '') return null;
  const file = req.file as File | undefined;
  if (!file || typeof file !== 'object' || typeof (file as { arrayBuffer?: unknown }).arrayBuffer !== 'function') {
    return null;
  }
  const rawHeader = req.options && typeof req.options === 'object' ? req.options.headerRow : undefined;
  let headerRow = typeof rawHeader === 'number' && Number.isFinite(rawHeader) ? Math.trunc(rawHeader) : 1;
  if (headerRow < 1) headerRow = 1;
  if (headerRow > MAX_HEADER_ROW) headerRow = MAX_HEADER_ROW;
  return { runId: req.runId, file, headerRow };
}
