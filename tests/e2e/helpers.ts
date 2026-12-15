import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const fixturesDir = path.join(repoRoot, 'tests', 'fixtures');

export const expected = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'expected.json'), 'utf8'));

export function fixturePath(name: string): string {
  return path.join(fixturesDir, name);
}

export async function uploadFixture(page: Page, name: string): Promise<void> {
  await page.getByTestId('file-input').setInputFiles(fixturePath(name));
}

export async function expectResult(page: Page): Promise<void> {
  await expect(page.getByTestId('analysis-result')).toBeVisible({ timeout: 20000 });
}

export async function expectInsights(page: Page, texts: string[]): Promise<void> {
  const items = page.getByTestId('insight-item');
  await expect(items).toHaveCount(texts.length);
  for (let i = 0; i < texts.length; i += 1) {
    await expect(items.nth(i)).toHaveText(texts[i]);
  }
}

/** 隐私运行时探针：CSP 违规、存储/网络 API 调用计数 */
export async function installPrivacyProbes(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as any;
    w.__cspViolations = [];
    w.__storageCalls = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      w.__cspViolations.push(`${e.violatedDirective}:${e.blockedURI}`);
    });
    const record = (name: string) => w.__storageCalls.push(name);
    try {
      const proto = Storage.prototype;
      const orig = proto.setItem;
      proto.setItem = function (this: Storage, ...args: [string, string]) {
        record('setItem');
        return orig.apply(this, args);
      };
      const origRemove = proto.removeItem;
      proto.removeItem = function (this: Storage, ...args: [string]) {
        record('removeItem');
        return origRemove.apply(this, args);
      };
    } catch {
      /* ignore */
    }
    try {
      const originalOpen = indexedDB.open.bind(indexedDB);
      indexedDB.open = ((...args: Parameters<typeof originalOpen>) => {
        record('indexedDB.open');
        return originalOpen(...args);
      }) as typeof indexedDB.open;
    } catch {
      /* ignore */
    }
    try {
      Object.defineProperty(Document.prototype, 'cookie', {
        configurable: true,
        get() {
          record('cookie.get');
          return '';
        },
        set() {
          record('cookie.set');
        },
      });
    } catch {
      /* ignore */
    }
    try {
      if (typeof caches !== 'undefined' && caches.open) {
        const origCachesOpen = caches.open.bind(caches);
        caches.open = ((...args: Parameters<typeof origCachesOpen>) => {
          record('caches.open');
          return origCachesOpen(...args);
        }) as typeof caches.open;
      }
    } catch {
      /* ignore */
    }
    try {
      navigator.sendBeacon = ((..._args: Parameters<typeof navigator.sendBeacon>) => {
        record('sendBeacon');
        return false;
      }) as typeof navigator.sendBeacon;
    } catch {
      /* ignore */
    }
    try {
      const origFetch = window.fetch ? window.fetch.bind(window) : null;
      window.fetch = ((...args: Parameters<typeof fetch>) => {
        record('fetch');
        if (origFetch) return origFetch(...args);
        return Promise.reject(new Error('fetch disabled'));
      }) as typeof fetch;
    } catch {
      /* ignore */
    }
    try {
      const origOpen = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: any[]) {
        record('xhr.open');
        return (origOpen as any).apply(this, args);
      } as typeof XMLHttpRequest.prototype.open;
    } catch {
      /* ignore */
    }
    try {
      const OrigWS = window.WebSocket;
      if (OrigWS) {
        const Wrapped = function (this: any, ...args: any[]) {
          record('WebSocket');
          return new (OrigWS as any)(...args);
        } as unknown as typeof WebSocket;
        Wrapped.prototype = OrigWS.prototype;
        window.WebSocket = Wrapped;
      }
    } catch {
      /* ignore */
    }
  });
}

export async function readProbes(page: Page): Promise<{ violations: string[]; storageCalls: string[] }> {
  return page.evaluate(() => {
    const w = window as any;
    return { violations: w.__cspViolations ?? [], storageCalls: w.__storageCalls ?? [] };
  });
}
