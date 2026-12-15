#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStaticServer } from './serve.mjs';

/**
 * 零依赖启动器（api.md §1.2、ADR-006）：
 * - 仅绑定 127.0.0.1；默认起始端口 4173，占用时自动顺延（+1..+50），仍占用则由系统分配；
 * - 打印实际地址并默认自动打开系统默认浏览器；支持 --port <n>（含 0=系统分配）与 --no-open；
 * - 可编程导出 startServer 供测试使用。
 */

const DEFAULT_PORT = 4173;
const PORT_SPAN = 50;
const DIST_MISSING_MESSAGE =
  '未找到构建产物，请使用发布包，或在开发机运行 npm ci && npm run build 后再启动。';
const NODE_TOO_LOW_MESSAGE =
  '当前 Node.js 版本过低。请安装 Node.js 20 LTS 或更高版本（https://nodejs.org/），安装完成后重新双击启动脚本；或联系技术同事协助安装。';

function isValidPort(n) {
  return Number.isInteger(n) && n >= 0 && n <= 65535;
}

/**
 * 解析 CLI 参数与环境变量。
 * --port 0 合法：表示由系统分配可用端口（评审 P2-3）。
 */
export function parseLaunchArgs(argv, env = process.env) {
  let port = null;
  let portInvalid = false;
  let noOpen = false;
  const unknown = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--no-open') {
      noOpen = true;
    } else if (arg === '--port') {
      const value = argv[i + 1];
      i += 1;
      if (value !== undefined && /^\d+$/.test(value)) {
        const parsed = Number(value);
        if (isValidPort(parsed)) port = parsed;
        else portInvalid = true;
      } else {
        portInvalid = true;
      }
    } else if (arg.startsWith('--port=')) {
      const value = arg.slice('--port='.length);
      if (/^\d+$/.test(value)) {
        const parsed = Number(value);
        if (isValidPort(parsed)) port = parsed;
        else portInvalid = true;
      } else {
        portInvalid = true;
      }
    } else {
      unknown.push(arg);
    }
  }
  if (port === null && !portInvalid && env && env.PORT !== undefined && env.PORT !== '') {
    if (/^\d+$/.test(env.PORT)) {
      const parsed = Number(env.PORT);
      if (isValidPort(parsed)) port = parsed;
    }
  }
  return {
    preferredPort: port ?? DEFAULT_PORT,
    noOpen,
    unknown,
    portInvalid,
  };
}

/** 自动打开默认浏览器：异步、失败不阻断服务，终端始终显示 URL */
export function defaultOpener(url, platform = process.platform) {
  return new Promise((resolve) => {
    try {
      let command;
      let args;
      if (platform === 'darwin') {
        command = 'open';
        args = [url];
      } else if (platform === 'win32') {
        command = 'cmd';
        args = ['/c', 'start', '', url];
      } else {
        command = 'xdg-open';
        args = [url];
      }
      const child = spawn(command, args, { stdio: 'ignore', detached: true });
      child.on('error', () => resolve(false));
      child.unref();
      resolve(true);
    } catch {
      resolve(false);
    }
  });
}

function listenOnce(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

/**
 * 启动静态服务（可编程接口）。
 * @param {object} options
 * @param {string} options.distDir 构建产物目录
 * @param {number} [options.preferredPort=4173] 起始端口（0 = 系统分配）
 * @param {string} [options.host='127.0.0.1'] 绑定地址（仅允许回环）
 * @param {boolean} [options.open=true] 是否自动打开浏览器
 * @param {(url: string) => unknown} [options.opener] 浏览器打开实现（测试可注入 mock）
 * @param {(line: string) => void} [options.log] 日志输出函数
 */
export async function startServer(options) {
  const {
    distDir,
    preferredPort = DEFAULT_PORT,
    host = '127.0.0.1',
    open = true,
    opener = defaultOpener,
    log = (line) => process.stdout.write(`${line}\n`),
    portSpan = PORT_SPAN,
  } = options ?? {};
  if (!distDir) throw new Error('distDir is required');
  if (host !== '127.0.0.1') {
    throw new Error('Only loopback host 127.0.0.1 is allowed');
  }
  const indexFile = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexFile)) {
    const err = new Error(DIST_MISSING_MESSAGE);
    err.code = 'DIST_MISSING';
    throw err;
  }

  const server = createStaticServer(distDir);
  let actualPort;
  let shifted = false;
  try {
    if (preferredPort === 0) {
      actualPort = await listenOnce(server, 0, host);
    } else {
      let bound = false;
      for (let offset = 0; offset <= portSpan; offset += 1) {
        const candidate = preferredPort + offset;
        if (candidate > 65535) break;
        try {
          actualPort = await listenOnce(server, candidate, host);
          shifted = offset > 0;
          bound = true;
          break;
        } catch (err) {
          if (err && err.code === 'EADDRINUSE') continue;
          throw err;
        }
      }
      if (!bound) {
        actualPort = await listenOnce(server, 0, host);
        shifted = true;
      }
    }
  } catch (err) {
    try {
      server.close();
    } catch {
      // ignore
    }
    throw err;
  }

  const url = `http://127.0.0.1:${actualPort}`;
  if (shifted && preferredPort !== 0) {
    log(`端口 ${preferredPort} 已被占用，已改用 ${actualPort}`);
  }
  log(`在浏览器中打开: ${url}`);
  log('按 Ctrl+C 停止服务');

  if (open) {
    try {
      Promise.resolve(opener(url)).catch(() => {});
    } catch {
      // 打开浏览器失败不影响服务
    }
  }

  return {
    port: actualPort,
    url,
    shifted,
    server,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      }),
  };
}

function isCliEntry() {
  if (!process.argv[1]) return false;
  try {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

async function mainCli() {
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  if (!Number.isFinite(nodeMajor) || nodeMajor < 20) {
    process.stderr.write(`${NODE_TOO_LOW_MESSAGE}\n`);
    process.exit(1);
  }
  const args = parseLaunchArgs(process.argv.slice(2), process.env);
  if (args.unknown.length > 0) {
    process.stderr.write(`已忽略未知参数：${args.unknown.join(' ')}\n`);
  }
  if (args.portInvalid) {
    process.stderr.write(`端口参数非法，已回退默认端口 ${DEFAULT_PORT}。\n`);
  }
  const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
  try {
    const handle = await startServer({
      distDir,
      preferredPort: args.preferredPort,
      open: !args.noOpen,
    });
    const shutdown = async () => {
      await handle.close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (err) {
    if (err && err.code === 'DIST_MISSING') {
      process.stderr.write(`${DIST_MISSING_MESSAGE}\n`);
    } else {
      process.stderr.write(`启动失败：${err instanceof Error ? err.message : String(err)}\n`);
    }
    process.exit(1);
  }
}

if (isCliEntry()) {
  mainCli();
}
