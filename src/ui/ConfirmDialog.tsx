import type { JSX } from 'react';
import { UI_TEXT } from '../copy/zh-CN';

export interface ConfirmDialogProps {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 清除数据确认框 */
export function ConfirmDialog({ open, onConfirm, onCancel }: ConfirmDialogProps): JSX.Element | null {
  if (!open) return null;
  return (
    <div className="dialog-backdrop" data-testid="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
      <div className="dialog-box">
        <h2 id="confirm-title" className="dialog-title">
          {UI_TEXT.confirmClearMessage}
        </h2>
        <div className="dialog-actions">
          <button type="button" className="secondary-button" data-testid="confirm-cancel" onClick={onCancel}>
            {UI_TEXT.cancelButton}
          </button>
          <button type="button" className="primary-button" data-testid="confirm-ok" onClick={onConfirm} autoFocus>
            {UI_TEXT.confirmButton}
          </button>
        </div>
      </div>
    </div>
  );
}
