import {
  type ErrorEvent as WorkerErrorEvent,
  type PhaseEvent,
  type ResultEvent,
  analysisReducer,
  type AppAction,
  type AppState,
  initialState,
} from './analysisReducer';
import { defaultWorkerFactory, type WorkerLike } from './workerClient';
import { MAX_HEADER_ROW, TIMEOUT_MS, type WorkerEvent } from '../core/types';

/**
 * 分析控制器：持有 File 引用、Worker 生命周期、90 s 硬超时定时器与 runId。
 * 可注入 workerFactory/setTimeout 以便单测（假计时器）。
 */

export interface ControllerDeps {
  workerFactory?: () => WorkerLike;
  setTimeoutFn?: (fn: () => void, ms: number) => number;
  clearTimeoutFn?: (id: number) => void;
  createRunId?: () => string;
  timeoutMs?: number;
}

function defaultCreateRunId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `run-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

export class AnalysisController {
  private state: AppState = initialState;
  private listeners = new Set<() => void>();
  private worker: WorkerLike | null = null;
  private timer: number | null = null;
  private activeRunId: string | null = null;
  private readonly workerFactory: () => WorkerLike;
  private readonly setTimeoutFn: (fn: () => void, ms: number) => number;
  private readonly clearTimeoutFn: (id: number) => void;
  private readonly createRunId: () => string;
  private readonly timeoutMs: number;

  constructor(deps: ControllerDeps = {}) {
    this.workerFactory = deps.workerFactory ?? defaultWorkerFactory;
    this.setTimeoutFn =
      deps.setTimeoutFn ?? ((fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number);
    this.clearTimeoutFn =
      deps.clearTimeoutFn ?? ((id) => globalThis.clearTimeout(id));
    this.createRunId = deps.createRunId ?? defaultCreateRunId;
    this.timeoutMs = deps.timeoutMs ?? TIMEOUT_MS;
  }

  getState(): AppState {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private dispatch(action: AppAction): void {
    const next = analysisReducer(this.state, action);
    if (next !== this.state) {
      this.state = next;
      for (const l of [...this.listeners]) l();
    }
  }

  private cleanupWorker(): void {
    if (this.timer !== null) {
      this.clearTimeoutFn(this.timer);
      this.timer = null;
    }
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // Worker 已不可用：忽略
      }
      this.worker = null;
    }
    this.activeRunId = null;
  }

  private startWorker(file: File, runId: string, headerRow: number): void {
    this.cleanupWorker();
    this.activeRunId = runId;
    let worker: WorkerLike;
    try {
      worker = this.workerFactory();
    } catch {
      this.dispatch({ type: 'WORKER_CRASH', runId });
      return;
    }
    this.worker = worker;
    worker.onmessage = (ev: MessageEvent) => {
      const event = ev.data as WorkerEvent | null | undefined;
      if (!event || typeof event !== 'object' || event.runId !== this.activeRunId) return;
      if (event.type === 'PHASE') {
        this.dispatch({ type: 'PHASE_EVENT', event: event as PhaseEvent });
      } else if (event.type === 'RESULT') {
        this.cleanupWorker();
        this.dispatch({ type: 'RESULT', event: event as ResultEvent });
      } else if (event.type === 'ERROR') {
        this.cleanupWorker();
        this.dispatch({ type: 'ERROR', event: event as WorkerErrorEvent });
      }
    };
    worker.onerror = () => {
      if (this.activeRunId !== runId) return;
      this.cleanupWorker();
      this.dispatch({ type: 'WORKER_CRASH', runId });
    };
    worker.onmessageerror = () => {
      if (this.activeRunId !== runId) return;
      this.cleanupWorker();
      this.dispatch({ type: 'WORKER_CRASH', runId });
    };
    this.timer = this.setTimeoutFn(() => {
      if (this.activeRunId !== runId) return;
      this.cleanupWorker();
      this.dispatch({ type: 'TIMEOUT', runId });
    }, this.timeoutMs);
    try {
      worker.postMessage({ type: 'ANALYZE', runId, file, options: { headerRow } });
    } catch {
      this.cleanupWorker();
      this.dispatch({ type: 'WORKER_CRASH', runId });
    }
  }

  /** 选择/拖入文件（即使当前处于其他状态也会先清理旧 Worker 与定时器） */
  selectFile(file: File): void {
    const runId = this.createRunId();
    this.cleanupWorker();
    this.dispatch({ type: 'SELECT_FILE', file, runId });
    if ((this.state as AppState).status === 'processing') {
      this.startWorker(file, runId, (this.state as AppState & { status: 'processing' }).headerRow);
    }
  }

  retry(): void {
    if (this.state.status !== 'error' || !this.state.canRetry || !this.state.file) return;
    const runId = this.createRunId();
    const file = this.state.file;
    const headerRow = this.state.headerRow;
    this.dispatch({ type: 'RETRY', runId });
    if ((this.state as AppState).status === 'processing') {
      this.startWorker(file, runId, headerRow);
    }
  }

  reparse(headerRow: number): void {
    if (!Number.isInteger(headerRow) || headerRow < 1 || headerRow > MAX_HEADER_ROW) return;
    if (this.state.status !== 'result' && this.state.status !== 'error') return;
    if (!this.state.file) return;
    const file = this.state.file;
    const runId = this.createRunId();
    this.cleanupWorker();
    this.dispatch({ type: 'REPARSE_HEADER', headerRow, runId });
    if ((this.state as AppState).status === 'processing') {
      this.startWorker(file, runId, headerRow);
    }
  }

  /** 确认清除：终止 Worker、清定时器、丢弃 File/结果/错误 → idle */
  confirmClear(): void {
    this.cleanupWorker();
    this.dispatch({ type: 'CONFIRM_CLEAR' });
  }

  cancelClear(): void {
    this.dispatch({ type: 'CANCEL_CLEAR' });
  }

  dispose(): void {
    this.cleanupWorker();
    this.listeners.clear();
  }
}
