import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type JSX } from 'react';
import { UI_TEXT } from '../copy/zh-CN';
import { AnalysisController } from '../state/analysisController';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { ErrorPanel } from '../ui/ErrorPanel';
import { FileUploader } from '../ui/FileUploader';
import { HeaderRowControl } from '../ui/HeaderRowControl';
import { OverviewPanel } from '../ui/OverviewPanel';
import { PhaseProgress } from '../ui/PhaseProgress';
import { Toast } from '../ui/Toast';

export interface AppProps {
  /** 测试注入控制器；默认新建（含 Worker 工厂） */
  controller?: AnalysisController;
}

const TOAST_DURATION_MS = 3000;

export function App({ controller: injected }: AppProps): JSX.Element {
  const controller = useMemo(() => injected ?? new AnalysisController(), [injected]);
  const state = useSyncExternalStore(
    useCallback((cb) => controller.subscribe(cb), [controller]),
    () => controller.getState(),
    () => controller.getState(),
  );
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  useEffect(() => {
    if (injected) return undefined;
    return () => controller.dispose();
  }, [controller, injected]);

  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    };
  }, []);

  const showToast = (message: string) => {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), TOAST_DURATION_MS);
  };

  const requestClear = () => {
    if (state.status === 'idle') return;
    setConfirmOpen(true);
  };

  const handleConfirmClear = () => {
    controller.confirmClear();
    setConfirmOpen(false);
    showToast(UI_TEXT.clearedToast);
  };

  const handleCancelClear = () => {
    controller.cancelClear();
    setConfirmOpen(false);
  };

  const fileForHeader = state.status === 'result' || state.status === 'error' ? state.file : null;

  return (
    <div className="app-root">
      <header className="app-header">
        <div>
          <h1 className="app-title">{UI_TEXT.appTitle}</h1>
          <p className="app-subtitle">{UI_TEXT.appSubtitle}</p>
        </div>
        {state.status !== 'idle' ? (
          <button
            type="button"
            className="secondary-button"
            data-testid="restart-button"
            onClick={requestClear}
          >
            {UI_TEXT.restartButton}
          </button>
        ) : null}
      </header>

      <main className="app-main">
        {state.status === 'idle' ? <FileUploader onFileSelected={(file) => controller.selectFile(file)} /> : null}

        {state.status === 'processing' ? (
          <>
            <PhaseProgress fileName={state.file.name} phases={state.phases} />
          </>
        ) : null}

        {state.status === 'error' ? (
          <>
            <ErrorPanel
              error={state.error}
              canRetry={state.canRetry}
              onRetry={() => controller.retry()}
              onUploadNew={requestClear}
            />
            {fileForHeader ? (
              <HeaderRowControl value={state.headerRow} onReparse={(n) => controller.reparse(n)} />
            ) : null}
          </>
        ) : null}

        {state.status === 'result' ? (
          <div data-testid="analysis-result">
            <div className="result-toolbar">
              <p className="result-file" data-testid="result-file-info">
                {UI_TEXT.fileInfoLabel}：{state.file.name}
              </p>
              <HeaderRowControl value={state.headerRow} onReparse={(n) => controller.reparse(n)} />
            </div>
            <OverviewPanel sheets={state.analysis.sheets} />
          </div>
        ) : null}
      </main>

      <ConfirmDialog open={confirmOpen} onConfirm={handleConfirmClear} onCancel={handleCancelClear} />
      <Toast message={toast} />
    </div>
  );
}
