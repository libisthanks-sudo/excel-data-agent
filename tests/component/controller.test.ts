import { describe, expect, it } from 'vitest';
import { AnalysisController } from '../../src/state/analysisController';
import type { WorkerLike } from '../../src/state/workerClient';
import type { AnalyzeRequest, WorkerEvent, WorkbookAnalysis } from '../../src/core/types';

class FakeWorker implements WorkerLike {
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  onmessageerror: ((ev: MessageEvent) => void) | null = null;
  posted: AnalyzeRequest[] = [];
  terminated = false;

  postMessage(message: unknown): void {
    this.posted.push(message as AnalyzeRequest);
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(event: WorkerEvent): void {
    this.onmessage?.({ data: event } as MessageEvent);
  }

  crash(): void {
    this.onerror?.({} as ErrorEvent);
  }
}

const analysis: WorkbookAnalysis = { fileName: 'a.xlsx', fileSize: 3, sheetCount: 0, sheets: [] };
const timings = { arrayBufferMs: 0, guardMs: 1, xlsxReadMs: 2, parseSheetsMs: 3, overviewMs: 1, insightsMs: 1 };

function makeController() {
  const workers: FakeWorker[] = [];
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let timerId = 0;
  let runSeq = 0;
  const controller = new AnalysisController({
    workerFactory: () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    },
    setTimeoutFn: (fn, ms) => {
      timerId += 1;
      timers.set(timerId, { fn, ms });
      return timerId;
    },
    clearTimeoutFn: (id) => {
      timers.delete(id);
    },
    createRunId: () => `run-${(runSeq += 1)}`,
  });
  return { controller, workers, timers };
}

function file(name = 'a.xlsx', content = 'data') {
  return new File([content], name);
}

describe('AnalysisController：Worker 生命周期、90s 超时、重试与重置', () => {
  it('选择合法文件：创建 Worker 派发 ANALYZE（headerRow=1）并设置 90s 定时器', () => {
    const { controller, workers, timers } = makeController();
    controller.selectFile(file());
    expect(workers).toHaveLength(1);
    expect(workers[0].posted).toHaveLength(1);
    expect(workers[0].posted[0]).toMatchObject({ type: 'ANALYZE', runId: 'run-1', options: { headerRow: 1 } });
    expect(workers[0].posted[0].file.name).toBe('a.xlsx');
    expect(controller.getState().status).toBe('processing');
    expect([...timers.values()][0].ms).toBe(90_000);
  });

  it('非法文件：不创建 Worker，进入不可重试 error', () => {
    const { controller, workers } = makeController();
    controller.selectFile(file('a.txt'));
    expect(workers).toHaveLength(0);
    expect(controller.getState()).toMatchObject({ status: 'error', canRetry: false, file: null, error: { code: 'UNSUPPORTED_FILE_TYPE' } });
  });

  it('PHASE/RESULT 消息：更新阶段、成功后 terminate Worker 并清定时器', () => {
    const { controller, workers, timers } = makeController();
    controller.selectFile(file());
    const w = workers[0];
    w.emit({ runId: 'run-1', type: 'PHASE', phase: 'read', status: 'start' });
    expect(controller.getState().status === 'processing' && controller.getState()).toMatchObject({ headerRow: 1 });
    w.emit({ runId: 'run-1', type: 'PHASE', phase: 'read', status: 'end' });
    w.emit({ runId: 'run-1', type: 'RESULT', analysis, elapsedMs: 5, timings });
    expect(w.terminated).toBe(true);
    expect(timers.size).toBe(0);
    expect(controller.getState()).toMatchObject({ status: 'result', analysis, headerRow: 1 });
  });

  it('90s 超时：terminate Worker、丢弃迟到消息、保留 File 并可重试（不重新选择文件）', () => {
    const { controller, workers, timers } = makeController();
    controller.selectFile(file());
    const w1 = workers[0];
    const timer = [...timers.values()][0];
    timer.fn();
    expect(w1.terminated).toBe(true);
    expect(controller.getState()).toMatchObject({ status: 'error', canRetry: true, error: { code: 'TIMEOUT' } });
    // 迟到消息被忽略
    w1.emit({ runId: 'run-1', type: 'RESULT', analysis, elapsedMs: 1, timings });
    expect(controller.getState().status).toBe('error');
    controller.retry();
    expect(workers).toHaveLength(2);
    expect(workers[1].posted[0]).toMatchObject({ type: 'ANALYZE', runId: 'run-2', options: { headerRow: 1 } });
    expect(workers[1].posted[0].file).toBe(w1.posted[0].file);
    workers[1].emit({ runId: 'run-2', type: 'RESULT', analysis, elapsedMs: 1, timings });
    expect(controller.getState().status).toBe('result');
  });

  it('Worker onerror → WORKER_FAILED 可重试；不可重试 ERROR 清空 File', () => {
    const { controller, workers } = makeController();
    controller.selectFile(file());
    workers[0].crash();
    expect(workers[0].terminated).toBe(true);
    expect(controller.getState()).toMatchObject({ status: 'error', canRetry: true, error: { code: 'WORKER_FAILED' } });

    controller.selectFile(file('b.xlsx'));
    workers[1].emit({ runId: 'run-2', type: 'ERROR', error: { code: 'ENCRYPTED_FILE', message: 'enc' } });
    expect(controller.getState()).toMatchObject({ status: 'error', canRetry: false, file: null, error: { code: 'ENCRYPTED_FILE' } });
    controller.retry();
    expect(workers).toHaveLength(2); // 不可重试，无新 Worker
  });

  it('表头行重新解析：终止旧 Worker、新 runId/new headerRow、结果替换失败保留在 error', () => {
    const { controller, workers } = makeController();
    controller.selectFile(file());
    workers[0].emit({ runId: 'run-1', type: 'RESULT', analysis, elapsedMs: 1, timings });
    controller.reparse(2);
    expect(workers[0].terminated).toBe(true);
    expect(workers).toHaveLength(2);
    expect(workers[1].posted[0]).toMatchObject({ type: 'ANALYZE', runId: 'run-2', options: { headerRow: 2 } });
    expect(controller.getState().status).toBe('processing');
    const newAnalysis = { ...analysis, sheetCount: 1 };
    workers[1].emit({ runId: 'run-2', type: 'RESULT', analysis: newAnalysis, elapsedMs: 1, timings });
    expect(controller.getState()).toMatchObject({ status: 'result', headerRow: 2, analysis: newAnalysis });
    // 非法表头行忽略
    controller.reparse(11);
    expect(controller.getState().status).toBe('result');
  });

  it('确认清除：终止 Worker、清定时器、回到 idle 且无残留', () => {
    const { controller, workers, timers } = makeController();
    controller.selectFile(file());
    const w = workers[0];
    controller.confirmClear();
    expect(w.terminated).toBe(true);
    expect(timers.size).toBe(0);
    expect(controller.getState()).toEqual({ status: 'idle' });
  });

  it('每次运行独立 Worker：重新选择文件前终止旧 Worker；旧 Worker 消息被忽略', () => {
    const { controller, workers } = makeController();
    controller.selectFile(file('one.xlsx'));
    const stale = workers[0];
    controller.selectFile(file('two.xlsx'));
    expect(stale.terminated).toBe(true);
    expect(workers).toHaveLength(2);
    stale.emit({ runId: 'run-1', type: 'RESULT', analysis, elapsedMs: 1, timings });
    const current = controller.getState();
    expect(current.status).toBe('processing');
    expect(current.status === 'processing' ? current.file.name : null).toBe('two.xlsx');
  });

  it('Worker 创建失败 → WORKER_CRASH（可重试）', () => {
    const controller = new AnalysisController({
      workerFactory: () => {
        throw new Error('no worker');
      },
      setTimeoutFn: () => 1,
      clearTimeoutFn: () => {},
      createRunId: () => 'r1',
    });
    controller.selectFile(file());
    expect(controller.getState()).toMatchObject({ status: 'error', canRetry: true, error: { code: 'WORKER_FAILED' } });
  });
});
