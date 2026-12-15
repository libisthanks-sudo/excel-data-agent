import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { JSX } from 'react';
import { App } from '../../src/app/App';
import type { WorkerEvent } from '../../src/core/types';
import { AnalysisController } from '../../src/state/analysisController';
import type { WorkerLike } from '../../src/state/workerClient';
import { analyzeFixture } from '../unit/testUtils';
import { ErrorBoundary } from '../../src/ui/ErrorBoundary';

class FakeWorker implements WorkerLike {
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  onmessageerror: ((ev: MessageEvent) => void) | null = null;
  posted: any[] = [];
  terminated = false;
  postMessage(message: unknown): void {
    this.posted.push(message);
  }
  terminate(): void {
    this.terminated = true;
  }
  emit(event: WorkerEvent): void {
    act(() => {
      this.onmessage?.({ data: event } as MessageEvent);
    });
  }
}

const timings = { arrayBufferMs: 0, guardMs: 0, xlsxReadMs: 0, parseSheetsMs: 0, overviewMs: 0, insightsMs: 0 };

let activeController: AnalysisController | null = null;

function setup() {
  const workers: FakeWorker[] = [];
  let seq = 0;
  const controller = new AnalysisController({
    workerFactory: () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    },
    createRunId: () => `run-${(seq += 1)}`,
  });
  activeController = controller;
  render(<App controller={controller} />);
  return { controller, workers };
}

function selectFile(name = 'sales.xlsx', content = 'data') {
  const input = screen.getByTestId('file-input') as HTMLInputElement;
  const file = new File([content], name, { type: 'application/octet-stream' });
  fireEvent.change(input, { target: { files: [file] } });
}

function emitResult(worker: FakeWorker, runId: string, fixtureName: string, headerRow = 1) {
  const analysis = {
    fileName: fixtureName,
    fileSize: 100,
    sheetCount: 1,
    sheets: analyzeFixture(fixtureName, headerRow),
  };
  worker.emit({ runId, type: 'RESULT', analysis, elapsedMs: 10, timings });
}

afterEach(() => {
  activeController?.dispose();
  activeController = null;
});

describe('App 组件与交互', () => {
  it('初始空白页：仅上传入口，无重新开始按钮', () => {
    setup();
    expect(screen.getByTestId('upload-area')).toBeInTheDocument();
    expect(screen.queryByTestId('restart-button')).toBeNull();
    expect(screen.queryByTestId('analysis-result')).toBeNull();
  });

  it('选择合法文件进入处理中：阶段进度、文件名与等待提示文案；收到 RESULT 后渲染概览与洞察', () => {
    const { workers } = setup();
    selectFile('ac1-sales-1000.xlsx');
    expect(workers).toHaveLength(1);
    expect(workers[0].posted[0]).toMatchObject({ type: 'ANALYZE', options: { headerRow: 1 } });
    expect(screen.getByTestId('phase-progress')).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByTestId('processing-file-name')).toHaveTextContent('ac1-sales-1000.xlsx');
    expect(screen.getByTestId('wait-hint')).toHaveTextContent('文件越大处理时间越长，请耐心等待（最长等待 90 秒）；超时可重试或拆分文件。');

    const w = workers[0];
    const runId = w.posted[0].runId;
    w.emit({ runId, type: 'PHASE', phase: 'read', status: 'start' });
    expect(screen.getByTestId('phase-read')).toHaveAttribute('data-status', 'running');
    w.emit({ runId, type: 'PHASE', phase: 'read', status: 'end' });
    w.emit({ runId, type: 'PHASE', phase: 'parse_sheet', status: 'start', sheetIndex: 0, sheetCount: 1, sheetName: '销售明细' });
    expect(screen.getByTestId('phase-parse_sheet-0')).toHaveTextContent('解析 Sheet 1/1');
    w.emit({ runId, type: 'PHASE', phase: 'parse_sheet', status: 'end', sheetIndex: 0, sheetCount: 1, sheetName: '销售明细' });
    w.emit({ runId, type: 'PHASE', phase: 'overview', status: 'start' });
    w.emit({ runId, type: 'PHASE', phase: 'overview', status: 'end' });
    w.emit({ runId, type: 'PHASE', phase: 'insights', status: 'start' });
    w.emit({ runId, type: 'PHASE', phase: 'insights', status: 'end' });
    emitResult(w, runId, 'ac1-sales-1000.xlsx');

    expect(screen.getByTestId('analysis-result')).toBeInTheDocument();
    expect(screen.getByTestId('sheet-name')).toHaveTextContent('销售明细');
    expect(screen.getByTestId('column-table')).toBeInTheDocument();
    const items = screen.getAllByTestId('insight-item');
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain('[销售明细] 区域：按销售额合计最高的是');
    expect(items[1].textContent).toContain('整体规模');
    expect(screen.getByTestId('result-file-info')).toHaveTextContent('ac1-sales-1000.xlsx');
  });

  it('非法文件：错误面板无重试；重新开始先确认，取消保持，确认后回空白页并显示 Toast', () => {
    const { workers } = setup();
    selectFile('notes.txt');
    expect(workers).toHaveLength(0);
    expect(screen.getByTestId('error-panel')).toBeInTheDocument();
    expect(screen.getByTestId('error-message')).toHaveTextContent('请上传未加密的 .xlsx 或 .xls 文件');
    expect(screen.queryByTestId('retry-button')).toBeNull();

    fireEvent.click(screen.getByTestId('restart-button'));
    expect(screen.getByTestId('confirm-dialog')).toHaveTextContent('将清除当前数据，是否继续？');
    fireEvent.click(screen.getByTestId('confirm-cancel'));
    expect(screen.queryByTestId('confirm-dialog')).toBeNull();
    expect(screen.getByTestId('error-panel')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('restart-button'));
    fireEvent.click(screen.getByTestId('confirm-ok'));
    expect(screen.getByTestId('upload-area')).toBeInTheDocument();
    expect(screen.queryByTestId('error-panel')).toBeNull();
    expect(screen.getByTestId('toast')).toHaveTextContent('已清除 / 已重新开始');
  });

  it('不可重试 ERROR（CORRUPT_FILE/ENCRYPTED_FILE）：显示损坏文案、无重试按钮并清空文件', () => {
    const { workers } = setup();
    selectFile('bad.xlsx');
    workers[0].emit({
      runId: workers[0].posted[0].runId,
      type: 'ERROR',
      error: { code: 'CORRUPT_FILE', message: '文件内容为空、损坏或不是有效的 Excel 文件。请检查文件后重新上传未加密的 .xlsx 或 .xls 文件。' },
    });
    expect(screen.getByTestId('error-panel')).toBeInTheDocument();
    expect(screen.getByTestId('error-message')).toHaveTextContent('损坏');
    expect(screen.queryByTestId('retry-button')).toBeNull();
    expect(screen.getByTestId('error-upload-new')).toBeInTheDocument();
  });

  it('可重试错误（INTERNAL_ERROR/TIMEOUT）：显示重试按钮，重试复用同一文件', () => {
    const { workers } = setup();
    selectFile('sales.xlsx');
    const firstFile = workers[0].posted[0].file;
    workers[0].emit({ runId: workers[0].posted[0].runId, type: 'ERROR', error: { code: 'TIMEOUT', message: '处理超时（超过 90 秒），已停止处理。请重试，或将文件拆分为更小的文件后重新上传。' } });
    expect(screen.getByTestId('error-panel')).toBeInTheDocument();
    expect(screen.getByTestId('error-message')).toHaveTextContent('处理超时');
    fireEvent.click(screen.getByTestId('retry-button'));
    expect(workers).toHaveLength(2);
    expect(workers[1].posted[0].file).toBe(firstFile);
    const runId = workers[1].posted[0].runId;
    emitResult(workers[1], runId, 'ac20-numeric-only.xlsx');
    expect(screen.getByTestId('analysis-result')).toBeInTheDocument();
  });

  it('结果页重新开始确认后清空旧结果；取消不破坏结果', () => {
    const { workers } = setup();
    selectFile('ac1-sales-1000.xlsx');
    emitResult(workers[0], workers[0].posted[0].runId, 'ac1-sales-1000.xlsx');
    expect(screen.getByTestId('analysis-result')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('restart-button'));
    fireEvent.click(screen.getByTestId('confirm-cancel'));
    expect(screen.getByTestId('analysis-result')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('restart-button'));
    fireEvent.click(screen.getByTestId('confirm-ok'));
    expect(screen.queryByTestId('analysis-result')).toBeNull();
    expect(screen.queryByText(/区域：按销售额合计最高/)).toBeNull();
    expect(screen.getByTestId('upload-area')).toBeInTheDocument();
    expect(screen.getByTestId('toast')).toHaveTextContent('已清除 / 已重新开始');
  });

  it('表头行重新解析：选择第 2 行触发新请求并替换旧结果', () => {
    const { workers } = setup();
    selectFile('ac5-title-row.xlsx');
    emitResult(workers[0], workers[0].posted[0].runId, 'ac5-title-row.xlsx', 1);
    expect(screen.getByTestId('warning-HEADER_ANOMALY')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('header-row-select'), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('reparse-button'));
    expect(workers).toHaveLength(2);
    expect(workers[1].posted[0]).toMatchObject({ type: 'ANALYZE', options: { headerRow: 2 } });
    expect(workers[0].terminated).toBe(true);
    const runId = workers[1].posted[0].runId;
    emitResult(workers[1], runId, 'ac5-title-row.xlsx', 2);
    expect(screen.queryByTestId('warning-HEADER_ANOMALY')).toBeNull();
    expect(screen.getByTestId('sheet-meta')).toHaveTextContent('识别到的表头行：2 行');
    expect(screen.getAllByTestId('insight-item')[0].textContent).toContain('按销售额合计最高的是「华东」');
  });

  it('AC16 展示：跳过无列名空列提示、命名空列「空列」标记、列数正确', () => {
    const { workers } = setup();
    selectFile('ac16-empty-cols.xlsx');
    emitResult(workers[0], workers[0].posted[0].runId, 'ac16-empty-cols.xlsx');
    const card = screen.getByTestId('sheet-card-0');
    expect(within(card).getByTestId('sheet-meta')).toHaveTextContent('列数：4');
    expect(within(card).getByTestId('sheet-meta')).toHaveTextContent('已跳过 1 列无列名空列');
    expect(within(card).getByTestId('empty-column-badge')).toHaveTextContent('空列');
    expect(within(card).getByTestId('warning-EMPTY_COLUMN')).toHaveTextContent('备注：空列');
  });

  it('无数据 Sheet：仅显示「无数据」，不渲染列概览/空列/洞察兜底', () => {
    const { workers } = setup();
    selectFile('ac8-header-only.xlsx');
    emitResult(workers[0], workers[0].posted[0].runId, 'ac8-header-only.xlsx');
    expect(screen.getByTestId('no-data-text')).toHaveTextContent('无数据');
    expect(screen.queryByTestId('column-table')).toBeNull();
    expect(screen.queryByTestId('empty-column-badge')).toBeNull();
    expect(screen.queryByTestId('no-insight-text')).toBeNull();
    expect(screen.queryByTestId('insight-item')).toBeNull();
  });

  it('无指标无维度：展示「未识别到可汇总的数值指标或可分组维度，仅展示概览」', () => {
    const { workers } = setup();
    selectFile('ac19-ratio-only.xlsx');
    emitResult(workers[0], workers[0].posted[0].runId, 'ac19-ratio-only.xlsx');
    expect(screen.getByTestId('no-insight-text')).toHaveTextContent('未识别到可汇总的数值指标或可分组维度，仅展示概览');
  });

  it('重复列名：概览与洞察展示 displayName（含列字母）', () => {
    const { workers } = setup();
    selectFile('dup-columns.xlsx');
    emitResult(workers[0], workers[0].posted[0].runId, 'dup-columns.xlsx');
    const names = screen.getAllByText(/销售额（[CF]列）/);
    expect(names.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId('insight-list')).toHaveTextContent('销售额（C列）');
  });

  it('ErrorBoundary 捕获渲染异常并显示不暴露堆栈的提示', () => {
    const Boom = (): JSX.Element => {
      throw new Error('boom');
    };
    const spy = console.error;
    console.error = () => {};
    try {
      render(
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>,
      );
      expect(screen.getByTestId('boundary-error')).toHaveTextContent('页面遇到意外错误');
    } finally {
      console.error = spy;
    }
  });
});
