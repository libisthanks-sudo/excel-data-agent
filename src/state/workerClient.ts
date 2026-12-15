/**
 * Worker 客户端：创建 Web Worker 与首屏预加载（评审 P2-2 解决方案）。
 * 页面加载时即创建并保活一个空闲 Worker，Vite 会立即请求 Worker chunk（同源静态资源），
 * 从而在「页面加载完成后切换离线」的 AC12 测试与真实离线缓存场景下都能成功启动分析；
 * 该 Worker 在首次运行时被取用，之后每次运行仍新建独立 Worker 并在结束后 terminate。
 */

export interface WorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((ev: MessageEvent) => void) | null;
  onerror: ((ev: ErrorEvent) => void) | null;
  onmessageerror: ((ev: MessageEvent) => void) | null;
}

let preloaded: WorkerLike | null = null;

export function spawnWorker(): WorkerLike {
  // Vite 将 URL(...) 静态解析为同源 worker chunk（模块 Worker）
  const worker = new Worker(new URL('../worker/excel.worker.ts', import.meta.url), { type: 'module' });
  return worker as unknown as WorkerLike;
}

export function preloadWorker(): void {
  if (preloaded) return;
  try {
    const worker = spawnWorker();
    // P3-1：预加载期间 Worker 加载失败（chunk 缺失/瞬时错误）时丢弃失效实例，
    // 避免首次分析取用已触发 error 的实例后只能等到 90s 硬超时；下次运行会重新创建 Worker。
    const discard = (): void => {
      if (preloaded === worker) preloaded = null;
      try {
        worker.terminate();
      } catch {
        // 忽略终止失败
      }
    };
    worker.onerror = discard;
    worker.onmessageerror = discard;
    preloaded = worker;
  } catch {
    preloaded = null;
  }
}

export function takePreloadedWorker(): WorkerLike | null {
  const worker = preloaded;
  preloaded = null;
  return worker;
}

export function defaultWorkerFactory(): WorkerLike {
  return takePreloadedWorker() ?? spawnWorker();
}
