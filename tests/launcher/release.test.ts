// @vitest-environment node
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { validateProductionDist } from '../../scripts/release-checks.mjs';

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

/**
 * 运行 npm 脚本（跨平台：Windows 通过 cmd.exe 调用 npm，避免直接 execFile npm.cmd 失败）。
 * BIGDATA-5：显式传入 NODE_ENV=test 模拟 Vitest 继承环境，验证 vite build 仍产出 React 生产构建。
 */
function runNpmScript(script: string, env: NodeJS.ProcessEnv): void {
  if (process.platform === 'win32') {
    execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `npm run ${script}`], {
      cwd: repoRoot,
      env,
      stdio: 'pipe',
      timeout: 120000,
    });
  } else {
    execFileSync('npm', ['run', script], {
      cwd: repoRoot,
      env,
      stdio: 'pipe',
      timeout: 120000,
    });
  }
}

beforeAll(() => {
  const env = { ...process.env, NODE_ENV: 'test' };
  runNpmScript('build', env);
  runNpmScript('release', env);
}, 180000);

/**
 * 清理测试临时目录。Windows 上文件句柄/安全扫描释放可能滞后，
 * 对 ENOTEMPTY/EBUSY 做外层重试（内层 rmSync 也带 maxRetries）。
 */
async function cleanupTmpDirs(): Promise<void> {
  for (const dir of tmpDirs.splice(0)) {
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (attempt === 11) {
          try {
            const list = (d: string): string[] =>
              fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
                const full = path.join(d, e.name);
                return e.isDirectory() ? [full, ...list(full)] : [full];
              });
            console.error(`[cleanup] failed to remove ${dir}:`, lastErr, 'remaining:', list(dir));
          } catch {
            /* ignore listing error */
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    if (lastErr) throw lastErr;
  }
}

afterEach(cleanupTmpDirs);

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

  it('BIGDATA-8 发布包内 start.bat 确定性规范化为 CRLF（含 CRLF、无裸 LF、无孤立 CR）', () => {
    const batPath = path.join(releaseDir, 'start.bat');
    const buf = fs.readFileSync(batPath);
    const text = buf.toString('utf8');
    expect(text).toContain('\r\n');
    expect(text).not.toMatch(/(?<!\r)\n/); // 无裸 LF
    expect(text).not.toMatch(/\r(?!\n)/); // 无孤立 CR
    expect(buf.length).toBeGreaterThan(text.length / 2);
    expect(text).toContain('chcp 65001');
    expect(text).toContain('npm ci ^&^& npm run build');
    // 与源文件仅允许换行符差异（无论源为 LF 还是 CRLF，产物一致）
    const srcText = fs.readFileSync(path.join(repoRoot, 'start.bat'), 'utf8');
    expect(text).toBe(srcText.replace(/\r\n|\r|\n/g, '\r\n'));
    // 其余脚本不强制 CRLF（start.command 为 LF）
    const command = fs.readFileSync(path.join(releaseDir, 'start.command'), 'utf8');
    expect(command).not.toContain('\r\n');
  });

  it('BIGDATA-5 生产构建校验：无 react.development/jsxDEV/绝对源码路径/source map（即使 NODE_ENV=test）', () => {
    const problems = validateProductionDist(path.join(repoRoot, 'dist'));
    expect(problems).toEqual([]);
    const releaseDist = path.join(releaseDir, 'dist');
    expect(validateProductionDist(releaseDist)).toEqual([]);
    const assets = fs.readdirSync(path.join(releaseDist, 'assets'));
    const mainAsset = assets.find((f) => /^index-.*\.js$/.test(f))!;
    const mainText = fs.readFileSync(path.join(releaseDist, 'assets', mainAsset), 'utf8');
    expect(mainText).not.toContain('react.development');
    expect(mainText).not.toContain('jsxDEV');
    expect(mainText).not.toMatch(/\/Users\/|\/home\//);
    expect(mainText).not.toContain('file:///Users/');
    expect(mainAsset.length).toBeGreaterThan(0);
    // dev 构建特征会被校验器拒绝
    const fakeDir = fs.mkdtempSync(path.join(repoRoot, 'tests', '.tmp-release-'));
    tmpDirs.push(fakeDir);
    fs.mkdirSync(path.join(fakeDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(fakeDir, 'index.html'), '<!doctype html><script>inline()</script>');
    fs.writeFileSync(
      path.join(fakeDir, 'assets', 'index-dev.js'),
      '// react.development.js jsxDEV("/Users/agent/repo/src/App.tsx")',
    );
    fs.writeFileSync(path.join(fakeDir, 'assets', 'index-dev.js.map'), '{}');
    const bad = validateProductionDist(fakeDir);
    expect(bad.some((p) => p.includes('React development'))).toBe(true);
    expect(bad.some((p) => p.includes('absolute source'))).toBe(true);
    expect(bad.some((p) => p.includes('source map'))).toBe(true);
    expect(bad.some((p) => p.includes('inline script'))).toBe(true);
  });

  it('干净临时目录（无 node_modules）离线运行发布包：页面与 Worker chunk 可加载且带 CSP', async () => {
    const tmp = fs.mkdtempSync(path.join(repoRoot, 'tests', '.tmp-release-'));
    tmpDirs.push(tmp);
    fs.cpSync(releaseDir, tmp, { recursive: true });
    const child = spawn(process.execPath, [path.join(tmp, 'server', 'launch.mjs'), '--no-open', '--port', '0'], {
      cwd: tmp,
      env: { ...process.env, HOME: tmp },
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
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            /* ignore */
          }
          resolve();
        }, 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        try {
          child.kill('SIGINT');
        } catch {
          clearTimeout(timer);
          resolve();
        }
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
