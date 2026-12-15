import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { preloadWorker } from './state/workerClient';
import './styles.css';

// 评审 P2-2：页面加载时预加载 Worker chunk（同源静态资源），保证页面加载后切换离线的 AC12 流程可用。
preloadWorker();

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>,
  );
}
