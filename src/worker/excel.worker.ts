import { serializeError } from '../core/errors';
import { parseAnalyzeRequest } from '../core/pipeline/protocol';
import { runPipeline } from '../core/pipeline/runPipeline';
import type { WorkerEvent } from '../core/types';

/**
 * Web Worker 入口（src/worker/excel.worker.ts）。
 * 仅接收白名单 ANALYZE 请求；在 Worker 内执行护栏、解析、统计与洞察。
 * 隐私边界：本文件（含其导入的 core）不得使用任何存储/网络 API，由 ESLint + 静态扫描门禁强制。
 */

interface WorkerLikeScope {
  onmessage: ((ev: MessageEvent) => void) | null;
  postMessage(message: unknown): void;
}

const scope = globalThis as unknown as WorkerLikeScope;

scope.onmessage = async (ev: MessageEvent): Promise<void> => {
  const req = parseAnalyzeRequest(ev.data);
  if (!req) return;
  const { runId, file, headerRow } = req;
  const post = (event: WorkerEvent): void => scope.postMessage(event);
  try {
    const abStart = performance.now();
    const buffer = await file.arrayBuffer();
    const arrayBufferMs = performance.now() - abStart;
    const result = await runPipeline({
      bytes: new Uint8Array(buffer),
      fileName: file.name,
      fileSize: file.size,
      headerRow,
      arrayBufferMs,
      emit: (payload) => post({ runId, type: 'PHASE', ...payload }),
    });
    post({
      runId,
      type: 'RESULT',
      analysis: result.analysis,
      elapsedMs: result.elapsedMs,
      timings: result.timings,
    });
  } catch (err) {
    post({ runId, type: 'ERROR', error: serializeError(err) });
  }
};
