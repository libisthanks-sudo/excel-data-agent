import type { JSX } from 'react';
import { UI_TEXT } from '../copy/zh-CN';
import type { SerializedError } from '../core/types';

export interface ErrorPanelProps {
  error: SerializedError;
  canRetry: boolean;
  onRetry: () => void;
  onUploadNew: () => void;
}

/** 错误面板：展示用户可理解的错误文案与下一步；可重试错误提供重试（复用 File） */
export function ErrorPanel({ error, canRetry, onRetry, onUploadNew }: ErrorPanelProps): JSX.Element {
  return (
    <section className="error-panel" data-testid="error-panel" role="alert">
      <h2 className="section-title">{UI_TEXT.errorTitle}</h2>
      <p className="error-message" data-testid="error-message">
        {error.message}
      </p>
      <div className="error-actions">
        {canRetry ? (
          <button type="button" className="primary-button" data-testid="retry-button" onClick={onRetry}>
            {UI_TEXT.retryButton}
          </button>
        ) : null}
        <button type="button" className="secondary-button" data-testid="error-upload-new" onClick={onUploadNew}>
          {UI_TEXT.reuploadButton}
        </button>
      </div>
    </section>
  );
}
