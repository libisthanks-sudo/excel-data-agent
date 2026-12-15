import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 生产构建：无 source map（避免泄露内部路径）、无内联脚本/样式（满足 CSP script-src 'self'）。
// BIGDATA-5：即使调用方继承 NODE_ENV=test（如 Vitest 中触发构建），build 命令也强制 production，
// 防止 React/JSX 开发构建（react.development / jsxDEV）与构建机绝对源码路径进入 dist/ 与发布包。
export default defineConfig(({ command }) => {
  if (command === 'build') {
    process.env.NODE_ENV = 'production';
  }
  return {
    plugins: [react()],
    define: command === 'build' ? { 'process.env.NODE_ENV': JSON.stringify('production') } : undefined,
    build: {
      target: 'es2022',
      sourcemap: false,
      cssCodeSplit: true,
      assetsInlineLimit: 0,
      modulePreload: { polyfill: false },
      rollupOptions: {
        output: {
          entryFileNames: 'assets/[name]-[hash].js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
    worker: {
      format: 'es',
      rollupOptions: {
        output: {
          entryFileNames: 'assets/[name]-[hash].js',
          chunkFileNames: 'assets/[name]-[hash].js',
        },
      },
    },
  };
});
