import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkerEvent, WorkbookAnalysis } from '../../src/core/types';
import { AnalysisController } from '../../src/state/analysisController';
import {
  defaultWorkerFactory,
  preloadWorker,
  takePreloadedWorker,
  type WorkerLike,
} from '../../src/state/workerClient';

class FakeWorker implements WorkerLike {
  static instances: FakeWorker[] = [];
  static throwOnConstruct = false;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  onmessageerror: ((ev: MessageEvent) => void) | null = null;
  posted: unknown[] = [];
  terminated = false;

  constructor(_url?: unknown, _opts?: unknown) {
    if (FakeWorker.throwOnConstruct) throw new Error('worker chunk load failed');
    FakeWorker.instances.push(this);
  }

  postMessage(message: unknown): void {
    this.posted.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(event: WorkerEvent): void {
    this.onmessage?.({ data: event } as MessageEvent);
  }
}

const analysis: WorkbookAnalysis = { fileName: 'a.xlsx', fileSize: 4, sheetCount: 0, sheets: [] };
const realTimings = { arrayBufferMs: 0, guardMs: 0, xlsxReadMs: 0, parseSheetsMs: 0, overviewMs: 0, insightsMs: 0 } as const;

let hadWorker = false;
let originalWorker: unknown;

beforeEach(() => {
  FakeWorker.instances = [];
  FakeWorker.throwOnConstruct = false;
  hadWorker = typeof (globalThis as { Worker?: unknown }).Worker !== 'undefined';
  originalWorker = (globalThis as { Worker?: unknown }).Worker;
  (globalThis as unknown as { Worker: unknown }).Worker = FakeWorker;
  // 清理上一个用例遗留的预加载实例
  const leftover = takePreloadedWorker();
  if (leftover) {
    try {
      leftover.terminate();
    } catch {
      /* ignore */
    }
  }
});

afterEach(() => {
  const leftover = takePreloadedWorker();
  if (leftover) leftover.terminate();
  if (hadWorker) (globalThis as unknown as { Worker: unknown }).Worker = originalWorker;
  else delete (globalThis as unknown as { Worker?: unknown }).Worker;
});

describe('P3-1 workerClient 预加载失败处理', () => {
  it('预加载 Worker 触发 error：丢弃并 terminate，后续 defaultWorkerFactory 创建新实例', () => {
    preloadWorker();
    expect(FakeWorker.instances).toHaveLength(1);
    const stale = FakeWorker.instances[0];
    stale.onerror?.({} as ErrorEvent);
    expect(stale.terminated).toBe(true);

    const fresh = defaultWorkerFactory();
    expect(FakeWorker.instances).toHaveLength(2);
    expect(fresh).toBe(FakeWorker.instances[1]);
    expect(fresh).not.toBe(stale);
  });

  it('预加载 Worker 触发 onmessageerror：同样丢弃失效实例', () => {
    preloadWorker();
    const stale = FakeWorker.instances[0];
    stale.onmessageerror?.({} as MessageEvent);
    expect(stale.terminated).toBe(true);
    const fresh = defaultWorkerFactory();
    expect(fresh).toBe(FakeWorker.instances[1]);
  });

  it('预加载期间 error 后首次分析使用新 Worker 正常完成，不挂起等待 90s 超时', () => {
    preloadWorker();
    const stale = FakeWorker.instances[0];
    stale.onerror?.({} as ErrorEvent);

    const controller = new AnalysisController();
    try {
      controller.selectFile(new File(['data'], 'a.xlsx'));
      expect(FakeWorker.instances).toHaveLength(2);
      const fresh = FakeWorker.instances[1];
      expect(fresh.posted).toHaveLength(1);
      const req = fresh.posted[0] as { runId: string; type: string };
      expect(req.type).toBe('ANALYZE');
      expect(controller.getState().status).toBe('processing');
      fresh.emit({ runId: req.runId, type: 'RESULT', analysis, elapsedMs: 1, timings: realTimings });
      expect(controller.getState().status).toBe('result');
      expect(fresh.terminated).toBe(true);
    } finally {
      controller.dispose();
    }
  });

  it('预加载时构造 Worker 抛错：不向上抛出且不污染预加载状态', () => {
    FakeWorker.throwOnConstruct = true;
    expect(() => preloadWorker()).not.toThrow();
    expect(takePreloadedWorker()).toBeNull();
    FakeWorker.throwOnConstruct = false;
    const worker = defaultWorkerFactory();
    expect(FakeWorker.instances).toHaveLength(1);
    expect(worker).toBe(FakeWorker.instances[0]);
  });
});
