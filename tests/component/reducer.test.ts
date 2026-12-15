import { describe, expect, it } from 'vitest';
import {
  analysisReducer,
  createInitialPhases,
  initialState,
  type AppState,
  type ProcessingState,
} from '../../src/state/analysisReducer';
import type { WorkbookAnalysis } from '../../src/core/types';

function makeFile(name = 'a.xlsx', content = 'abc'): File {
  return new File([content], name, { type: 'application/octet-stream' });
}

function processingState(overrides: Partial<ProcessingState> = {}): ProcessingState {
  return {
    status: 'processing',
    file: makeFile(),
    runId: 'run-1',
    headerRow: 1,
    phases: createInitialPhases(),
    ...overrides,
  };
}

const analysis: WorkbookAnalysis = { fileName: 'a.xlsx', fileSize: 3, sheetCount: 0, sheets: [] };

describe('analysisReducer：状态迁移与 runId 过滤（api.md §5）', () => {
  it('SELECT_FILE：合法文件进入 processing（headerRow=1，初始阶段）；非法进入 error 且不保留 File', () => {
    const ok = analysisReducer(initialState, { type: 'SELECT_FILE', file: makeFile('a.XLSX'), runId: 'r1' });
    expect(ok.status).toBe('processing');
    if (ok.status === 'processing') {
      expect(ok.headerRow).toBe(1);
      expect(ok.runId).toBe('r1');
      expect(ok.phases.map((p) => [p.key, p.status])).toEqual([
        ['read', 'pending'],
        ['overview', 'pending'],
        ['insights', 'pending'],
      ]);
    }

    const badType = analysisReducer(initialState, { type: 'SELECT_FILE', file: makeFile('a.txt'), runId: 'r1' });
    expect(badType).toMatchObject({
      status: 'error',
      file: null,
      canRetry: false,
      error: { code: 'UNSUPPORTED_FILE_TYPE' },
    });

    const empty = analysisReducer(initialState, { type: 'SELECT_FILE', file: makeFile('a.xlsx', ''), runId: 'r1' });
    expect(empty).toMatchObject({ status: 'error', file: null, error: { code: 'CORRUPT_FILE' } });

    const huge = Object.defineProperty(new File(['x'], 'big.xlsx'), 'size', { value: 20 * 1024 * 1024 + 1 });
    const tooLarge = analysisReducer(initialState, { type: 'SELECT_FILE', file: huge, runId: 'r1' });
    expect(tooLarge).toMatchObject({ status: 'error', file: null, error: { code: 'FILE_TOO_LARGE' } });
  });

  it('PHASE_EVENT：按顺序更新阶段；parse_sheet 动态插入 Sheet 阶段；不匹配 runId 丢弃', () => {
    let state: AppState = processingState();
    state = analysisReducer(state, { type: 'PHASE_EVENT', event: { runId: 'run-1', type: 'PHASE', phase: 'read', status: 'start' } });
    expect(state.status === 'processing' && state.phases[0].status).toBe('running');
    state = analysisReducer(state, { type: 'PHASE_EVENT', event: { runId: 'run-1', type: 'PHASE', phase: 'read', status: 'end' } });
    expect(state.status === 'processing' && state.phases[0].status).toBe('done');
    state = analysisReducer(state, {
      type: 'PHASE_EVENT',
      event: { runId: 'run-1', type: 'PHASE', phase: 'parse_sheet', status: 'start', sheetIndex: 0, sheetCount: 2, sheetName: 'A' },
    });
    if (state.status === 'processing') {
      expect(state.phases.map((p) => `${p.key}:${p.sheetIndex ?? ''}:${p.status}`)).toEqual([
        'read::done',
        'parse_sheet:0:running',
        'parse_sheet:1:pending',
        'overview::pending',
        'insights::pending',
      ]);
      expect(state.phases[1].label).toBe('解析 Sheet 1/2');
      expect(state.phases[1].sheetName).toBe('A');
    } else {
      throw new Error('expected processing');
    }
    state = analysisReducer(state, {
      type: 'PHASE_EVENT',
      event: { runId: 'run-1', type: 'PHASE', phase: 'parse_sheet', status: 'end', sheetIndex: 0, sheetCount: 2, sheetName: 'A' },
    });
    expect(state.status === 'processing' && state.phases[1].status).toBe('done');

    // 过期 runId 丢弃
    const stale = analysisReducer(state, { type: 'PHASE_EVENT', event: { runId: 'other', type: 'PHASE', phase: 'overview', status: 'start' } });
    expect(stale).toBe(state);
  });

  it('RESULT：匹配 runId → result；不匹配丢弃', () => {
    const state = processingState();
    const result = analysisReducer(state, {
      type: 'RESULT',
      event: { runId: 'run-1', type: 'RESULT', analysis, elapsedMs: 10, timings: { arrayBufferMs: 0, guardMs: 0, xlsxReadMs: 0, parseSheetsMs: 0, overviewMs: 0, insightsMs: 0 } },
    });
    expect(result).toMatchObject({ status: 'result', file: state.file, analysis, headerRow: 1 });
    expect(analysisReducer(state, {
      type: 'RESULT',
      event: { runId: 'run-2', type: 'RESULT', analysis, elapsedMs: 10, timings: { arrayBufferMs: 0, guardMs: 0, xlsxReadMs: 0, parseSheetsMs: 0, overviewMs: 0, insightsMs: 0 } },
    })).toBe(state);
  });

  it('ERROR：可重试错误保留 File 并标记阶段 failed；不可重试错误清空 File', () => {
    let state: AppState = processingState();
    state = analysisReducer(state, { type: 'PHASE_EVENT', event: { runId: 'run-1', type: 'PHASE', phase: 'read', status: 'start' } });
    const retryable = analysisReducer(state, {
      type: 'ERROR',
      event: { runId: 'run-1', type: 'ERROR', error: { code: 'INTERNAL_ERROR', message: 'err' } },
    });
    expect(retryable).toMatchObject({ status: 'error', canRetry: true, error: { code: 'INTERNAL_ERROR' } });
    if (retryable.status === 'error') {
      expect(retryable.file).toBeInstanceOf(File);
      expect(retryable.phases?.[0].status).toBe('failed');
    }

    const fatal = analysisReducer(state, {
      type: 'ERROR',
      event: { runId: 'run-1', type: 'ERROR', error: { code: 'ENCRYPTED_FILE', message: 'enc' } },
    });
    expect(fatal).toMatchObject({ status: 'error', file: null, canRetry: false, error: { code: 'ENCRYPTED_FILE' } });
    const stale = analysisReducer(processingState(), {
      type: 'ERROR',
      event: { runId: 'other', type: 'ERROR', error: { code: 'INTERNAL_ERROR', message: 'err' } },
    });
    expect(stale.status).toBe('processing');
  });

  it('TIMEOUT / WORKER_CRASH：保留 File 可重试；runId 不匹配丢弃', () => {
    const state = processingState();
    const timeout = analysisReducer(state, { type: 'TIMEOUT', runId: 'run-1' });
    expect(timeout).toMatchObject({ status: 'error', canRetry: true, error: { code: 'TIMEOUT' } });
    if (timeout.status === 'error') expect(timeout.file).toBe(state.file);
    expect(analysisReducer(state, { type: 'TIMEOUT', runId: 'x' }).status).toBe('processing');

    const crash = analysisReducer(state, { type: 'WORKER_CRASH', runId: 'run-1' });
    expect(crash).toMatchObject({ status: 'error', canRetry: true, error: { code: 'WORKER_FAILED' } });
  });

  it('REPARSE_HEADER：result/可重试 error 有 file 时进入 processing；非法表头行或缺失 file 忽略', () => {
    const resultState: AppState = { status: 'result', file: makeFile(), analysis, headerRow: 1 };
    const reparsed = analysisReducer(resultState, { type: 'REPARSE_HEADER', headerRow: 2, runId: 'r2' });
    expect(reparsed).toMatchObject({ status: 'processing', headerRow: 2, runId: 'r2' });
    expect(analysisReducer(resultState, { type: 'REPARSE_HEADER', headerRow: 0, runId: 'r2' })).toBe(resultState);
    expect(analysisReducer(resultState, { type: 'REPARSE_HEADER', headerRow: 11, runId: 'r2' })).toBe(resultState);
    const errorNoFile: AppState = {
      status: 'error',
      file: null,
      error: { code: 'CORRUPT_FILE', message: 'x' },
      headerRow: 1,
      canRetry: false,
    };
    expect(analysisReducer(errorNoFile, { type: 'REPARSE_HEADER', headerRow: 2, runId: 'r2' })).toBe(errorNoFile);
    const errorWithFile: AppState = { ...errorNoFile, file: makeFile(), canRetry: true };
    expect(analysisReducer(errorWithFile, { type: 'REPARSE_HEADER', headerRow: 3, runId: 'r2' })).toMatchObject({
      status: 'processing',
      headerRow: 3,
    });
  });

  it('RETRY：仅 error + canRetry + file 有效，复用 File 与 headerRow', () => {
    const file = makeFile();
    const err: AppState = {
      status: 'error',
      file,
      error: { code: 'TIMEOUT', message: 'x' },
      headerRow: 3,
      canRetry: true,
    };
    const retried = analysisReducer(err, { type: 'RETRY', runId: 'r3' });
    expect(retried).toMatchObject({ status: 'processing', file, headerRow: 3, runId: 'r3' });
    expect(analysisReducer({ ...err, canRetry: false }, { type: 'RETRY', runId: 'r3' })).toMatchObject({ status: 'error' });
    const resultState: AppState = { status: 'result', file, analysis, headerRow: 1 };
    expect(analysisReducer(resultState, { type: 'RETRY', runId: 'r3' })).toBe(resultState);
  });

  it('CONFIRM_CLEAR 清空为 idle；CANCEL_CLEAR 无变化；非法状态下动作防呆', () => {
    const resultState: AppState = { status: 'result', file: makeFile(), analysis, headerRow: 1 };
    expect(analysisReducer(resultState, { type: 'CONFIRM_CLEAR' })).toEqual({ status: 'idle' });
    expect(analysisReducer(resultState, { type: 'CANCEL_CLEAR' })).toBe(resultState);
    expect(analysisReducer(initialState, { type: 'RETRY', runId: 'x' })).toBe(initialState);
    expect(analysisReducer(initialState, { type: 'TIMEOUT', runId: 'x' })).toBe(initialState);
    expect(analysisReducer(initialState, { type: 'PHASE_EVENT', event: { runId: 'x', type: 'PHASE', phase: 'read', status: 'start' } })).toBe(initialState);
  });
});
