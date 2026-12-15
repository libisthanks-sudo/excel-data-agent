import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 零依赖本机静态服务器（api.md §1.1）：
 * - 仅服务 dist/ 内静态文件，支持 GET/HEAD；其他方法 405；
 * - 所有响应（含 Worker JS、404/405）统一附加 CSP 与安全头；
 * - 路径规范化防目录穿越；index 与普通资源 no-store，带哈希的 /assets/* 可缓存；
 * - 不接收上传、不解析文件、无状态、不写文件。
 */

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

export const SECURITY_HEADERS = {
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function contentTypeFor(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

function sendWithHeaders(res, status, headers, body) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  if (body !== undefined) res.end(body);
  else res.end();
}

/**
 * 创建静态请求处理器。
 * @param {string} distDir 构建产物目录（绝对或相对路径）
 */
export function createStaticHandler(distDir) {
  const root = path.resolve(distDir);

  return function handle(req, res) {
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      sendWithHeaders(res, 405, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' }, method === 'HEAD' ? undefined : 'Method Not Allowed');
      return;
    }

    let pathname;
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      pathname = decodeURIComponent(url.pathname);
    } catch {
      sendWithHeaders(res, 400, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' }, 'Bad Request');
      return;
    }
    if (pathname.includes('\0')) {
      sendWithHeaders(res, 400, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' }, 'Bad Request');
      return;
    }

    const relativePath = pathname === '/' ? '/index.html' : pathname;
    const filePath = path.resolve(root, `.${relativePath}`);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
      sendWithHeaders(res, 403, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' }, 'Forbidden');
      return;
    }

    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      sendWithHeaders(res, 404, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' }, method === 'HEAD' ? undefined : 'Not Found');
      return;
    }
    if (!stat.isFile()) {
      sendWithHeaders(res, 404, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' }, method === 'HEAD' ? undefined : 'Not Found');
      return;
    }

    const cacheControl = pathname.startsWith('/assets/')
      ? 'public, max-age=31536000, immutable'
      : 'no-store';
    const headers = {
      'Content-Type': contentTypeFor(filePath),
      'Content-Length': String(stat.size),
      'Cache-Control': cacheControl,
    };
    if (method === 'HEAD') {
      sendWithHeaders(res, 200, headers);
      return;
    }
    res.writeHead(200, { ...SECURITY_HEADERS, ...headers });
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      res.destroy();
    });
    stream.pipe(res);
  };
}

/** 创建未监听的 http.Server（供 launch.mjs 或测试使用） */
export function createStaticServer(distDir) {
  return http.createServer(createStaticHandler(distDir));
}
