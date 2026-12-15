import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 静态隐私门禁（评审 P1-5）：覆盖 src/（含 src/worker/），禁止一切持久化/网络/动态执行 API。
 * 与 eslint.config.js 的 no-restricted-* 规则双保险。
 */

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const srcDir = path.join(repoRoot, 'src');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(p);
  }
  return out;
}

function stripComments(source: string): string {
  // 去掉块注释与行注释（简单实现，足够用于源码门禁；字符串内的注释符号不影响禁用 API 判定）
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const BANNED: Array<{ label: string; re: RegExp }> = [
  { label: 'localStorage', re: /\blocalStorage\b/ },
  { label: 'sessionStorage', re: /\bsessionStorage\b/ },
  { label: 'indexedDB', re: /\bindexedDB\b/ },
  { label: 'caches', re: /\bcaches\b/ },
  { label: 'document.cookie', re: /\bdocument\s*\.\s*cookie\b/ },
  { label: 'fetch', re: /\bfetch\b/ },
  { label: 'XMLHttpRequest', re: /\bXMLHttpRequest\b/ },
  { label: 'WebSocket', re: /\bWebSocket\b/ },
  { label: 'EventSource', re: /\bEventSource\b/ },
  { label: 'sendBeacon', re: /\bsendBeacon\b/ },
  { label: 'importScripts', re: /\bimportScripts\b/ },
  { label: 'eval', re: /(?:^|[^A-Za-z0-9_$])eval\s*\(/ },
  { label: 'new Function', re: /\bnew\s+Function\b/ },
  { label: 'dynamic import()', re: /(?:^|[^A-Za-z0-9_$.])import\s*\(/ },
  { label: 'dangerouslySetInnerHTML', re: /\bdangerouslySetInnerHTML\b/ },
  { label: 'ServiceWorker', re: /\bserviceWorker\b/ },
];

describe('静态隐私门禁（src/ 含 src/worker）', () => {
  it('源码（含 src/worker/**）不得出现存储/网络/动态执行 API', () => {
    const files = walk(srcDir);
    expect(files.length).toBeGreaterThan(5);
    expect(files.some((f) => f.includes(`${path.sep}worker${path.sep}`))).toBe(true);
    const violations: string[] = [];
    for (const file of files) {
      const raw = fs.readFileSync(file, 'utf8');
      const code = stripComments(raw);
      for (const { label, re } of BANNED) {
        if (re.test(code)) {
          violations.push(`${path.relative(repoRoot, file)}: ${label}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('Worker 仅通过静态同源 URL 创建（new Worker(new URL(...))）', () => {
    const files = walk(srcDir);
    for (const file of files) {
      const code = stripComments(fs.readFileSync(file, 'utf8'));
      if (!/\bnew\s+Worker\s*\(/.test(code)) continue;
      expect(code, file).toMatch(/new\s+Worker\s*\(\s*new\s+URL\s*\(/);
      expect(code, file).not.toMatch(/new\s+Worker\s*\(\s*[`'"]/);
    }
  });

  it('index.html 无内联脚本/样式与外部资源引用', () => {
    const html = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    expect(html).not.toMatch(/<style/i);
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).not.toMatch(/<[^>]+\son\w+\s*=/i);
  });
});
