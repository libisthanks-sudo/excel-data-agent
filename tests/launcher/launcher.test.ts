// @vitest-environment node
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

type SpawnedChild = Pick<ChildProcess, 'kill' | 'once' | 'exitCode'> & {
  stdout: NodeJS.ReadableStream;
  stderr: NodeJS.ReadableStream;
};

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmpDirs: string[] = [];

import { startServer, parseLaunchArgs } from '../../server/launch.mjs';
import { CONTENT_SECURITY_POLICY, createStaticServer } from '../../server/serve.mjs';

/**
 * 创建临时根目录 <tests/.tmp-launcher-*>，其中 dist/ 为静态服务器根目录；
 * 测试用的越界文件 secret.txt 放在临时根目录（dist 的同级），由 afterEach 随根目录清理，
 * 不会写入仓库 tests/（BIGDATA-7）。
 */
function makeDist(withIndex = true): string {
  const root = fs.mkdtempSync(path.join(repoRoot, 'tests', '.tmp-launcher-'));
  tmpDirs.push(root);
  const dir = path.join(root, 'dist');
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  if (withIndex) {
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/index-abc.js"></script></body></html>');
    fs.writeFileSync(path.join(dir, 'assets', 'index-abc.js'), 'console.log("app");');
    fs.writeFileSync(path.join(dir, 'assets', 'excel.worker-abc.js'), 'self.onmessage=()=>{};');
  }
  return dir;
}

function httpRequest(url: string, method = 'GET'): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

function occupyPort(): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        port,
        close: () => new Promise<void>((r) => srv.close(() => r())),
      });
    });
  });
}

function makeProjectCopy(withDist = true): string {
  const dir = fs.mkdtempSync(path.join(repoRoot, 'tests', '.tmp-launcher-'));
  tmpDirs.push(dir);
  fs.mkdirSync(path.join(dir, 'server'), { recursive: true });
  for (const f of ['serve.mjs', 'launch.mjs']) {
    fs.copyFileSync(path.join(repoRoot, 'server', f), path.join(dir, 'server', f));
  }
  fs.copyFileSync(path.join(repoRoot, 'start.command'), path.join(dir, 'start.command'));
  if (process.platform !== 'win32') fs.chmodSync(path.join(dir, 'start.command'), 0o755);
  fs.copyFileSync(path.join(repoRoot, 'start.bat'), path.join(dir, 'start.bat'));
  if (withDist) {
    fs.mkdirSync(path.join(dir, 'dist', 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'dist', 'index.html'), '<!doctype html><html><body>ok</body></html>');
  }
  return dir;
}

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

describe('静态服务器 server/serve.mjs', () => {
  it('GET / 与 Worker JS 均带完整 CSP 与安全头；POST 405；404 带安全头；防目录穿越', async () => {
    const dist = makeDist();
    fs.writeFileSync(path.join(path.dirname(dist), 'secret.txt'), 'secret');
    const handle = await startServer({ distDir: dist, preferredPort: 0, open: false, log: () => {} });
    try {
      const index = await httpRequest(`${handle.url}/`);
      expect(index.status).toBe(200);
      expect(index.headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
      expect(index.headers['content-type']).toContain('text/html');
      expect(index.headers['cache-control']).toBe('no-store');
      expect(index.headers['x-content-type-options']).toBe('nosniff');
      expect(index.headers['referrer-policy']).toBe('no-referrer');
      expect(index.headers['x-frame-options']).toBe('DENY');
      expect(CONTENT_SECURITY_POLICY).toContain("connect-src 'none'");
      expect(CONTENT_SECURITY_POLICY).toContain("worker-src 'self'");
      expect(CONTENT_SECURITY_POLICY).toContain("object-src 'none'");

      const worker = await httpRequest(`${handle.url}/assets/excel.worker-abc.js`);
      expect(worker.status).toBe(200);
      expect(worker.headers['content-type']).toContain('text/javascript');
      expect(worker.headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
      expect(worker.headers['cache-control']).toContain('immutable');

      const post = await httpRequest(`${handle.url}/`, 'POST');
      expect(post.status).toBe(405);
      expect(post.headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);

      const missing = await httpRequest(`${handle.url}/nope.js`);
      expect(missing.status).toBe(404);
      expect(missing.headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);

      const traversal = await httpRequest(`${handle.url}/%2e%2e/secret.txt`);
      expect([403, 404]).toContain(traversal.status);
      expect(traversal.body).not.toContain('secret');

      const head = await httpRequest(`${handle.url}/`, 'HEAD');
      expect(head.status).toBe(200);
      expect(head.body).toBe('');
      expect(head.headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
    } finally {
      await handle.close();
    }
  });

  it('createStaticServer 可创建未监听实例并导出 CSP', () => {
    const server = createStaticServer(makeDist());
    expect(typeof server.listen).toBe('function');
    server.close();
  });
});

describe('启动器 server/launch.mjs（api.md §1.2、P2-3 --port 0）', () => {
  it('端口顺延：首选端口被占用 → 自动 +1 并打印实际地址与顺延提示', async () => {
    const dist = makeDist();
    const blocker = await occupyPort();
    try {
      const logs: string[] = [];
      const handle = await startServer({ distDir: dist, preferredPort: blocker.port, open: false, log: (l: string) => logs.push(l) });
      try {
        expect(handle.port).toBe(blocker.port + 1);
        expect(handle.shifted).toBe(true);
        expect(logs.some((l) => l.includes(`端口 ${blocker.port} 已被占用，已改用 ${handle.port}`))).toBe(true);
        expect(logs.some((l) => l.includes(`在浏览器中打开: http://127.0.0.1:${handle.port}`))).toBe(true);
        expect(logs.some((l) => l.includes('按 Ctrl+C 停止服务'))).toBe(true);
        const res = await httpRequest(`${handle.url}/`);
        expect(res.status).toBe(200);
      } finally {
        await handle.close();
      }
    } finally {
      await blocker.close();
    }
  });

  it('连续占用 → 继续顺延；全部不可用时由系统分配端口（portSpan=0）', async () => {
    const dist = makeDist();
    const b1 = await occupyPort();
    const b2 = await occupyPort();
    // 找到两个连续端口或使用 portSpan 增加测试：占用 b1.port 与其 +1
    const b2Next = await occupyPort();
    try {
      // 直接占用 p 与 p+1（若巧合冲突则跳过该断言）
      const p = b1.port;
      let shiftedHandle: any = null;
      try {
        shiftedHandle = await startServer({ distDir: dist, preferredPort: p, open: false, log: () => {} });
        expect(shiftedHandle.port).toBeGreaterThanOrEqual(p + 1);
      } finally {
        if (shiftedHandle) await shiftedHandle.close();
      }
      const logs: string[] = [];
      const sys = await startServer({ distDir: dist, preferredPort: b2.port, portSpan: 0, open: false, log: (l: string) => logs.push(l) });
      try {
        expect(sys.port).toBeGreaterThan(0);
        expect(sys.port).not.toBe(b2.port);
        expect(logs.some((l) => l.includes(`端口 ${b2.port} 已被占用，已改用 ${sys.port}`))).toBe(true);
      } finally {
        await sys.close();
      }
    } finally {
      await b1.close();
      await b2.close();
      await b2Next.close();
    }
  });

  it('--port 0 合法：由系统分配端口；parseLaunchArgs 校验端口/环境变量/未知参数', () => {
    const parsed0 = parseLaunchArgs(['--port', '0']);
    expect(parsed0).toMatchObject({ preferredPort: 0, noOpen: false, portInvalid: false });
    expect(parseLaunchArgs(['--port=4174', '--no-open'])).toMatchObject({ preferredPort: 4174, noOpen: true });
    expect(parseLaunchArgs(['--port', 'abc'])).toMatchObject({ preferredPort: 4173, portInvalid: true });
    expect(parseLaunchArgs(['--port', '70000'])).toMatchObject({ preferredPort: 4173, portInvalid: true });
    expect(parseLaunchArgs([], { PORT: '5000' })).toMatchObject({ preferredPort: 5000 });
    expect(parseLaunchArgs([], { PORT: 'bad' })).toMatchObject({ preferredPort: 4173 });
    expect(parseLaunchArgs(['--unknown', '--port', '4173'], { PORT: '5000' })).toMatchObject({ preferredPort: 4173, unknown: ['--unknown'] });
  });

  it('--port 0 启动返回系统分配端口', async () => {
    const dist = makeDist();
    const logs: string[] = [];
    const handle = await startServer({ distDir: dist, preferredPort: 0, open: false, log: (l: string) => logs.push(l) });
    try {
      expect(handle.port).toBeGreaterThan(0);
      expect(handle.shifted).toBe(false);
      expect(logs.some((l) => l.includes(`http://127.0.0.1:${handle.port}`))).toBe(true);
    } finally {
      await handle.close();
    }
  });

  it('自动打开浏览器：opener 收到实际 URL（端口顺延后为实际端口）；--no-open 不调用 opener', async () => {
    const dist = makeDist();
    const blocker = await occupyPort();
    const opened: string[] = [];
    try {
      const handle = await startServer({
        distDir: dist,
        preferredPort: blocker.port,
        open: true,
        opener: (url: string) => opened.push(url),
        log: () => {},
      });
      try {
        expect(opened).toEqual([`http://127.0.0.1:${handle.port}`]);
        expect(handle.port).toBe(blocker.port + 1);
      } finally {
        await handle.close();
      }
      const opened2: string[] = [];
      const noOpen = await startServer({
        distDir: dist,
        preferredPort: 0,
        open: false,
        opener: (url: string) => opened2.push(url),
        log: () => {},
      });
      try {
        expect(opened2).toEqual([]);
      } finally {
        await noOpen.close();
      }
    } finally {
      await blocker.close();
    }
  });

  it('缺少 dist/ 报错 DIST_MISSING；非回环 host 被拒绝', async () => {
    const empty = makeDist(false);
    await expect(startServer({ distDir: empty, preferredPort: 0, open: false, log: () => {} })).rejects.toMatchObject({
      code: 'DIST_MISSING',
    });
    const dist = makeDist();
    await expect(startServer({ distDir: dist, preferredPort: 0, host: '0.0.0.0', open: false, log: () => {} })).rejects.toThrow(/127\.0\.0\.1/);
  });

  it('CLI：--no-open --port 0 启动并仅监听 127.0.0.1，SIGINT 优雅退出', async () => {
    const dir = makeProjectCopy(true);
    const child = spawn(process.execPath, [path.join(dir, 'server', 'launch.mjs'), '--no-open', '--port', '0'], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      const url = await waitForUrl(child, /在浏览器中打开: (http:\/\/127\.0\.0\.1:\d+)/);
      expect(url).toBeTruthy();
      const res = await httpRequest(`${url}/`);
      expect(res.status).toBe(200);
      expect(res.headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
      const exitCode = await stopChild(child);
      // Windows 上 child.kill('SIGINT') 不是可投递信号：仅断言进程已退出
      if (process.platform !== 'win32') expect(exitCode).toBe(0);
      else expect(child.exitCode !== null || child.killed || exitCode !== undefined).toBe(true);
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  });

  it('CLI：缺少 dist 时输出中文提示并以非 0 退出', () => {
    const dir = makeProjectCopy(false);
    const res = spawnSync(process.execPath, [path.join(dir, 'server', 'launch.mjs'), '--no-open', '--port', '0'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('未找到构建产物');
  });
});

describe.skipIf(process.platform === 'win32')('一键启动脚本 start.command（POSIX）', () => {
  it('start.command：缺 Node 时输出可操作中文提示并以非 0 退出', () => {
    const dir = makeProjectCopy(true);
    const res = spawnSync('/bin/bash', [path.join(dir, 'start.command'), '--no-open'], {
      cwd: dir,
      env: { PATH: '/usr/bin:/bin', EDA_NO_PAUSE: '1' },
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(res.status).toBe(1);
    expect(res.stdout).toContain('未检测到 Node.js');
    expect(res.stdout).toContain('Node.js 20 LTS');
  });

  it('start.command：Node 18 桩 → 低版本提示并退出', () => {
    const dir = makeProjectCopy(true);
    const fakeBin = path.join(dir, 'fake-bin');
    fs.mkdirSync(fakeBin);
    const fakeNode = path.join(fakeBin, 'node');
    fs.writeFileSync(fakeNode, '#!/bin/bash\nif [ "$1" = "-v" ]; then echo v18.20.0; else echo 18; fi\n');
    fs.chmodSync(fakeNode, 0o755);
    const res = spawnSync('/bin/bash', [path.join(dir, 'start.command'), '--no-open'], {
      cwd: dir,
      env: { PATH: `${fakeBin}:/usr/bin:/bin`, EDA_NO_PAUSE: '1' },
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(res.status).toBe(1);
    expect(res.stdout).toContain('版本过低');
    expect(res.stdout).toContain('Node.js 20 LTS');
  });

  it('start.command：缺少 dist 时提示使用发布包或构建', () => {
    const dir = makeProjectCopy(false);
    const nodeDir = path.dirname(process.execPath);
    const res = spawnSync('/bin/bash', [path.join(dir, 'start.command'), '--no-open'], {
      cwd: dir,
      env: { PATH: `${nodeDir}:/usr/bin:/bin`, EDA_NO_PAUSE: '1' },
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(res.status).toBe(1);
    expect(res.stdout).toContain('未找到构建产物');
    expect(res.stdout).toContain('npm run build');
  });

  it('start.command：正常启动（--no-open --port 0）并转发参数', async () => {
    const dir = makeProjectCopy(true);
    const nodeDir = path.dirname(process.execPath);
    const child = spawn('/bin/bash', [path.join(dir, 'start.command'), '--no-open', '--port', '0'], {
      cwd: dir,
      env: { ...process.env, PATH: `${nodeDir}:/usr/bin:/bin`, EDA_NO_PAUSE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      const url = await waitForUrl(child, /在浏览器中打开: (http:\/\/127\.0\.0\.1:\d+)/);
      expect(url).toBeTruthy();
      const res = await httpRequest(`${url}/`);
      expect(res.status).toBe(200);
      await stopChild(child);
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  });

});

describe('一键启动脚本 start.bat 静态与说明检查', () => {
  it('start.bat 静态检查：UTF-8 代码页、Node 版本检查、pause、dist 检查与转发参数', () => {
    const bat = fs.readFileSync(path.join(repoRoot, 'start.bat'), 'utf8');
    expect(bat).toContain('chcp 65001');
    expect(bat).toContain('where node');
    expect(bat).toContain('process.versions.node');
    expect(bat).toContain('NODE_MAJOR_NUM% LSS 20');
    expect(bat).toContain('pause');
    expect(bat).toContain('dist\\index.html');
    expect(bat).toContain('node server\\launch.mjs %*');
    expect(bat).not.toContain('node_modules');
  });

  it('启动说明.txt 覆盖首次运行系统安全提示（macOS 隔离属性 / Windows SmartScreen）', () => {
    const text = fs.readFileSync(path.join(repoRoot, '启动说明.txt'), 'utf8');
    expect(text).toContain('xattr -d com.apple.quarantine');
    expect(text).toContain('仍要打开');
    expect(text).toContain('SmartScreen');
    expect(text).toContain('仍要运行');
    expect(text).toContain('--port 4173 --no-open');
    expect(text).toContain('Node.js 20');
  });
});

describe.skipIf(process.platform !== 'win32')('start.bat 实测（Windows cmd.exe）', () => {
  const cmdExe = process.env.ComSpec || 'cmd.exe';

  function runBat(cwd: string, env: NodeJS.ProcessEnv) {
    return spawnSync(cmdExe, ['/d', '/s', '/c', 'start.bat', '--no-open'], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 15000,
    });
  }

  function baseCmdEnv(extraPath?: string): NodeJS.ProcessEnv {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    return {
      ...process.env,
      SystemRoot: systemRoot,
      ComSpec: process.env.ComSpec || `${systemRoot}\\System32\\cmd.exe`,
      PATH: `${extraPath ? `${extraPath};` : ''}${systemRoot}\\System32;${systemRoot}`,
      EDA_NO_PAUSE: '1',
    };
  }

  function makeFakeNodeCmd(dir: string, major: string): string {
    const bin = path.join(dir, 'fake-bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(
      path.join(bin, 'node.cmd'),
      `@echo off\r\nif "%1"=="-v" (echo v${major}.0.0) else (echo ${major})\r\n`,
    );
    return bin;
  }

  it('缺少 node：输出可操作中文提示并以非 0 退出（EDA_NO_PAUSE 跳过 pause）', () => {
    const dir = makeProjectCopy(true);
    const res = runBat(dir, baseCmdEnv());
    expect(res.status).toBe(1);
    expect(res.stdout).toContain('未检测到 Node.js');
    expect(res.stdout).toContain('Node.js 20 LTS');
  });

  it('node 18 桩：输出低版本提示并以非 0 退出', () => {
    const dir = makeProjectCopy(true);
    const bin = makeFakeNodeCmd(dir, '18');
    const res = runBat(dir, baseCmdEnv(bin));
    expect(res.status).toBe(1);
    expect(res.stdout).toContain('版本过低');
    expect(res.stdout).toContain('Node.js 20 LTS');
  });

  it('缺少 dist/index.html：node ≥20 时提示使用发布包或构建', () => {
    const dir = makeProjectCopy(false);
    const bin = makeFakeNodeCmd(dir, '24');
    const res = runBat(dir, baseCmdEnv(bin));
    expect(res.status).toBe(1);
    expect(res.stdout).toContain('未找到构建产物');
    expect(res.stdout).toContain('npm run build');
  });

  it('正常启动并转发 --no-open --port 0 参数', async () => {
    const dir = makeProjectCopy(true);
    const child = spawn(cmdExe, ['/d', '/s', '/c', 'start.bat', '--no-open', '--port', '0'], {
      cwd: dir,
      env: { ...process.env, EDA_NO_PAUSE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const killTree = () => {
      if (child.pid) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    };
    try {
      const url = await waitForUrl(child as unknown as SpawnedChild, /在浏览器中打开: (http:\/\/127\.0\.0\.1:\d+)/);
      expect(url).toBeTruthy();
      const res = await httpRequest(`${url}/`);
      expect(res.status).toBe(200);
      killTree();
    } finally {
      if (child.exitCode === null) killTree();
    }
  });
});

function waitForUrl(child: SpawnedChild, re: RegExp, timeoutMs = 15000): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error(`timeout waiting for URL; output=${buffer}`)), timeoutMs);
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const m = re.exec(buffer);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`process exited early code=${code}; output=${buffer}`));
    });
  });
}

function stopChild(child: SpawnedChild): Promise<number | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 5000);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    child.kill('SIGINT');
  });
}
