import { Component, type ErrorInfo, type JSX, type ReactNode } from 'react';
import { UI_TEXT } from '../copy/zh-CN';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

/** React Error Boundary：渲染异常不白屏，显示可重新加载的提示（不暴露堆栈） */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // 生产构建不输出堆栈/不上报遥测
  }

  override render(): JSX.Element {
    if (this.state.hasError) {
      return (
        <main className="app-main">
          <section className="error-panel" data-testid="boundary-error" role="alert">
            <h2 className="section-title">{UI_TEXT.internalErrorTitle}</h2>
            <p className="error-message">{UI_TEXT.internalErrorBody}</p>
            <button type="button" className="primary-button" onClick={() => window.location.reload()}>
              {UI_TEXT.reloadButton}
            </button>
          </section>
        </main>
      );
    }
    return <>{this.props.children}</>;
  }
}
