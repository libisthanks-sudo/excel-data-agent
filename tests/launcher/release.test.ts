// @vitest-environment node
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

type SpawnedChild = Pick<ChildProcess, 'kill' | 'once' | 'exitCode'> & {
  stdout: NodeJS.ReadableStream;
  stderr: NodeJS.ReadableStream;
};

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmpDirs: string[] = [];

function httpRequest(url: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      })
      .on('error', reject);
  });
}

function waitForUrl(child: SpawnedChild, re: RegExp, timeoutMs = 15000): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error(`timeout waiting for URL; output=${buffer}`)), timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const m = re.exec(buffer);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`process exited early code=${code}; output=${buffer}`));
    });
  });
}

beforeAll(() => {
  execFileSync('npm', ['run', 'build'], { cwd: repoRoot, stdio: 'pipe', timeout: 120000 });
  execFileSync('npm', ['run', 'release'], { cwd: repoRoot, stdio: 'pipe', timeout: 120000 });
}, 180000);

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('T9 发布包（npm run release）与离线运行', () => {
  const releaseDir = path.join(repoRoot, 'release', 'excel-data-agent');

  it('发布包包含预构建 dist、server、双平台脚本、启动说明与第三方声明，不含源码/node_modules', () => {
    for (const rel of [
      'dist/index.html',
      'dist/THIRD_PARTY_NOTICES.md',
      'server/serve.mjs',
      'server/launch.mjs',
      'start.command',
      'start.bat',
      '启动说明.txt',
      'THIRD_PARTY_NOTICES.md',
    ]) {
      expect(fs.existsSync(path.join(releaseDir, rel)), rel).toBe(true);
    }
    for (const forbidden of ['node_modules', 'src', 'tests', 'scripts', 'design', 'package.json', 'package-lock.json']) {
      expect(fs.existsSync(path.join(releaseDir, forbidden)), forbidden).toBe(false);
    }
    const assets = fs.readdirSync(path.join(releaseDir, 'dist', 'assets'));
    expect(assets.some((f) => /excel\.worker-.*\.js$/.test(f))).toBe(true);
    expect(assets.some((f) => /index-.*\.js$/.test(f))).toBe(true);
    expect(assets.some((f) => /\.map$/.test(f))).toBe(false); // 不泄露 source map
  });

  it('干净临时目录（无 node_modules）离线运行发布包：页面与 Worker chunk 可加载且带 CSP', async () => {
    const tmp = fs.mkdtempSync(path.join(repoRoot, 'tests', '.tmp-release-'));
    tmpDirs.push(tmp);
    fs.cpSync(releaseDir, tmp, { recursive: true });
    const child = spawn(process.execPath, [path.join(tmp, 'server', 'launch.mjs'), '--no-open', '--port', '0'], {
      cwd: tmp,
      env: { PATH: process.env.PATH ?? '', HOME: tmp },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      const url = await waitForUrl(child, /在浏览器中打开: (http:\/\/127\.0\.0\.1:\d+)/);
      const index = await httpRequest(`${url}/`);
      expect(index.status).toBe(200);
      expect(index.headers['content-security-policy']).toContain("connect-src 'none'");
      const workerAsset = fs.readdirSync(path.join(tmp, 'dist', 'assets')).find((f) => /excel\.worker-.*\.js$/.test(f))!;
      const worker = await httpRequest(`${url}/assets/${workerAsset}`);
      expect(worker.status).toBe(200);
      expect(worker.headers['content-security-policy']).toContain("worker-src 'self'");
      expect(worker.headers['content-security-policy']).toContain("connect-src 'none'");
      await new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        child.kill('SIGINT');
      });
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  });

  it('构建产物无内联脚本与外部资源引用；verify-deps 通过', () => {
    const html = fs.readFileSync(path.join(repoRoot, 'dist', 'index.html'), 'utf8');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    expect(html).not.toMatch(/<link[^>]+href=["']https?:/i);
    expect(html).not.toMatch(/<script[^>]+src=["']https?:/i);
    for (const file of fs.readdirSync(path.join(repoRoot, 'dist', 'assets'))) {
      const text = fs.readFileSync(path.join(repoRoot, 'dist', 'assets', file), 'utf8');
      // 仅允许 XML 命名空间等非资源引用；禁止 CSS @import/url 外链与脚本外链模式
      expect(text, file).not.toMatch(/@import\s+["']?https?:/i);
      expect(text, file).not.toMatch(/url\(\s*["']?https?:/i);
      expect(text, file).not.toMatch(/\bimport\s*\(\s*["'`]https?:/i);
    }
    const out = execFileSync(process.execPath, [path.join(repoRoot, 'scripts', 'verify-deps.mjs')], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    expect(out).toContain('全部校验通过');
  });
});
