import { phaseLabel } from '../copy/zh-CN';
import { errorMessageFor, isRetryableErrorCode } from '../core/errors';
import {
  MAX_HEADER_ROW,
  type SerializedError,
  type WorkerEvent,
  type WorkbookAnalysis,
} from '../core/types';
import { validateFileMeta } from './validation';

/**
 * 单页状态机（api.md §5）：纯函数 reducer，所有异步事件按 runId 过滤。
 */

export interface PhaseState {
  key: 'read' | 'parse_sheet' | 'overview' | 'insights';
  label: string;
  sheetIndex?: number;
  sheetCount?: number;
  sheetName?: string;
  status: 'pending' | 'running' | 'done' | 'failed';
}

export interface IdleState {
  status: 'idle';
}

export interface ProcessingState {
  status: 'processing';
  file: File;
  runId: string;
  headerRow: number;
  phases: PhaseState[];
}

export interface ResultState {
  status: 'result';
  file: File;
  analysis: WorkbookAnalysis;
  headerRow: number;
}

export interface ErrorState {
  status: 'error';
  file: File | null;
  error: SerializedError;
  headerRow: number;
  canRetry: boolean;
  phases?: PhaseState[];
}

export type AppState = IdleState | ProcessingState | ResultState | ErrorState;

export const initialState: AppState = { status: 'idle' };

export function createInitialPhases(): PhaseState[] {
  return [
    { key: 'read', label: phaseLabel('read'), status: 'pending' },
    { key: 'overview', label: phaseLabel('overview'), status: 'pending' },
    { key: 'insights', label: phaseLabel('insights'), status: 'pending' },
  ];
}

export type PhaseEvent = Extract<WorkerEvent, { type: 'PHASE' }>;
export type ResultEvent = Extract<WorkerEvent, { type: 'RESULT' }>;
export type ErrorEvent = Extract<WorkerEvent, { type: 'ERROR' }>;

export type AppAction =
  | { type: 'SELECT_FILE'; file: File; runId: string }
  | { type: 'REPARSE_HEADER'; headerRow: number; runId: string }
  | { type: 'RETRY'; runId: string }
  | { type: 'PHASE_EVENT'; event: PhaseEvent }
  | { type: 'RESULT'; event: ResultEvent }
  | { type: 'ERROR'; event: ErrorEvent }
  | { type: 'TIMEOUT'; runId: string }
  | { type: 'WORKER_CRASH'; runId: string }
  | { type: 'CONFIRM_CLEAR' }
  | { type: 'CANCEL_CLEAR' };

function markRunningFailed(phases: PhaseState[] | undefined): PhaseState[] | undefined {
  if (!phases) return undefined;
  return phases.map((p) => (p.status === 'running' ? { ...p, status: 'failed' } : p));
}

function applyPhaseEvent(phases: PhaseState[], event: PhaseEvent): PhaseState[] {
  let next = phases.map((p) => ({ ...p }));
  const find = (key: PhaseState['key']) => next.findIndex((p) => p.key === key);
  if (event.phase === 'read' || event.phase === 'overview' || event.phase === 'insights') {
    const idx = find(event.phase);
    if (idx >= 0) {
      next[idx].status = event.status === 'start' ? 'running' : 'done';
    }
    return next;
  }
  // parse_sheet
  const sheetIndex = event.sheetIndex ?? 0;
  const sheetCount = event.sheetCount ?? 1;
  const hasParsePhases = next.some((p) => p.key === 'parse_sheet');
  if (!hasParsePhases) {
    const overviewIdx = find('overview');
    const insertAt = overviewIdx >= 0 ? overviewIdx : next.length;
    const entries: PhaseState[] = [];
    for (let i = 0; i < sheetCount; i += 1) {
      entries.push({
        key: 'parse_sheet',
        label: phaseLabel('parse_sheet', i, sheetCount),
        sheetIndex: i,
        sheetCount,
        status: 'pending',
      });
    }
    next = [...next.slice(0, insertAt), ...entries, ...next.slice(insertAt)];
  }
  const idx = next.findIndex((p) => p.key === 'parse_sheet' && p.sheetIndex === sheetIndex);
  if (idx >= 0) {
    if (event.sheetName !== undefined) next[idx].sheetName = event.sheetName;
    next[idx].status = event.status === 'start' ? 'running' : 'done';
  }
  return next;
}

export function analysisReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case 'SELECT_FILE': {
      const code = validateFileMeta(action.file);
      if (code) {
        return {
          status: 'error',
          file: null,
          error: { code, message: errorMessageFor(code) },
          headerRow: 1,
          canRetry: false,
        };
      }
      return {
        status: 'processing',
        file: action.file,
        runId: action.runId,
        headerRow: 1,
        phases: createInitialPhases(),
      };
    }
    case 'REPARSE_HEADER': {
      if (state.status !== 'result' && state.status !== 'error') return state;
      if (!state.file) return state;
      const headerRow = action.headerRow;
      if (!Number.isInteger(headerRow) || headerRow < 1 || headerRow > MAX_HEADER_ROW) return state;
      return {
        status: 'processing',
        file: state.file,
        runId: action.runId,
        headerRow,
        phases: createInitialPhases(),
      };
    }
    case 'RETRY': {
      if (state.status !== 'error') return state;
      if (!state.canRetry || !state.file) return state;
      return {
        status: 'processing',
        file: state.file,
        runId: action.runId,
        headerRow: state.headerRow,
        phases: createInitialPhases(),
      };
    }
    case 'PHASE_EVENT': {
      if (state.status !== 'processing') return state;
      if (action.event.runId !== state.runId) return state;
      return { ...state, phases: applyPhaseEvent(state.phases, action.event) };
    }
    case 'RESULT': {
      if (state.status !== 'processing') return state;
      if (action.event.runId !== state.runId) return state;
      return {
        status: 'result',
        file: state.file,
        analysis: action.event.analysis,
        headerRow: state.headerRow,
      };
    }
    case 'ERROR': {
      if (state.status !== 'processing') return state;
      if (action.event.runId !== state.runId) return state;
      const code = action.event.error.code;
      const canRetry = isRetryableErrorCode(code);
      const message = action.event.error.message || errorMessageFor(code);
      return {
        status: 'error',
        file: canRetry ? state.file : null,
        error: { ...action.event.error, message },
        headerRow: state.headerRow,
        canRetry,
        phases: markRunningFailed(state.phases),
      };
    }
    case 'TIMEOUT': {
      if (state.status !== 'processing') return state;
      if (action.runId !== state.runId) return state;
      return {
        status: 'error',
        file: state.file,
        error: { code: 'TIMEOUT', message: errorMessageFor('TIMEOUT') },
        headerRow: state.headerRow,
        canRetry: true,
        phases: markRunningFailed(state.phases),
      };
    }
    case 'WORKER_CRASH': {
      if (state.status !== 'processing') return state;
      if (action.runId !== state.runId) return state;
      return {
        status: 'error',
        file: state.file,
        error: { code: 'WORKER_FAILED', message: errorMessageFor('WORKER_FAILED') },
        headerRow: state.headerRow,
        canRetry: true,
        phases: markRunningFailed(state.phases),
      };
    }
    case 'CONFIRM_CLEAR':
      return { status: 'idle' };
    case 'CANCEL_CLEAR':
      return state;
    default:
      return state;
  }
}
