import type { JSX } from 'react';

export interface ToastProps {
  message: string | null;
}

/** 轻量状态提示（清除确认） */
export function Toast({ message }: ToastProps): JSX.Element | null {
  if (!message) return null;
  return (
    <div className="toast" role="status" data-testid="toast">
      {message}
    </div>
  );
}
