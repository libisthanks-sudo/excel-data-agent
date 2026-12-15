// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

/**
 * 隐私静态门禁（评审 P1-5）：src/（含 src/worker/）禁止出现任何持久化、网络、动态代码执行 API。
 * 与 tests/unit/privacy-static.test.ts 的源码扫描双保险。
 */
const PRIVACY_RESTRICTED_GLOBALS = [
  { name: 'localStorage', message: '隐私约束：禁止持久化 API（localStorage）' },
  { name: 'sessionStorage', message: '隐私约束：禁止持久化 API（sessionStorage）' },
  { name: 'indexedDB', message: '隐私约束：禁止持久化 API（indexedDB）' },
  { name: 'caches', message: '隐私约束：禁止 Cache Storage API' },
  { name: 'fetch', message: '隐私约束：禁止网络请求 API（fetch）' },
  { name: 'XMLHttpRequest', message: '隐私约束：禁止网络请求 API（XMLHttpRequest）' },
  { name: 'WebSocket', message: '隐私约束：禁止网络请求 API（WebSocket）' },
  { name: 'EventSource', message: '隐私约束：禁止网络请求 API（EventSource）' },
  { name: 'importScripts', message: '隐私约束：禁止 importScripts' },
  { name: 'eval', message: '隐私约束：禁止 eval' },
];

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'release/**',
      'node_modules/**',
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
      'vendor/**',
      'design/**',
      'tests/fixtures/generated/**',
      'tests/perf/generated/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-empty': ['error', { allowEmptyCatch: false }],
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },
  {
    files: ['scripts/perf-bench.mjs'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser },
    },
    rules: {
      'no-restricted-globals': ['error', ...PRIVACY_RESTRICTED_GLOBALS],
      'no-restricted-properties': [
        'error',
        { object: 'window', property: 'localStorage', message: '隐私约束：禁止持久化 API' },
        { object: 'window', property: 'sessionStorage', message: '隐私约束：禁止持久化 API' },
        { object: 'window', property: 'indexedDB', message: '隐私约束：禁止持久化 API' },
        { object: 'window', property: 'caches', message: '隐私约束：禁止缓存 API' },
        { object: 'window', property: 'fetch', message: '隐私约束：禁止网络请求' },
        { object: 'document', property: 'cookie', message: '隐私约束：禁止 Cookie' },
        { object: 'navigator', property: 'sendBeacon', message: '隐私约束：禁止网络请求' },
        { object: 'globalThis', property: 'localStorage', message: '隐私约束：禁止持久化 API' },
        { object: 'globalThis', property: 'fetch', message: '隐私约束：禁止网络请求' },
        { object: 'globalThis', property: 'indexedDB', message: '隐私约束：禁止持久化 API' },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression',
          message: '隐私约束：禁止动态 import()（静态同源打包）',
        },
        {
          selector: 'NewExpression[callee.name="Function"]',
          message: '隐私约束：禁止 new Function',
        },
        {
          selector: 'NewExpression[callee.name="Worker"] > TemplateLiteral',
          message: '隐私约束：禁止以非静态 URL 创建 Worker',
        },
      ],
    },
  },
);
