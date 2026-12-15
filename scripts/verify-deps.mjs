#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

/**
 * 依赖完整性校验（评审 P2-6）：
 * - vendor/ SheetJS tarball 存在、SHA-256 与 vendor/README.md 记录一致；
 * - tarball 内 package.json 版本 >= 0.20.2，LICENSE 存在；
 * - package.json 以 file:vendor/... 引用，package-lock.json 存在；
 * - THIRD_PARTY_NOTICES.md 含 SheetJS 与 Apache 许可；若 dist/ 存在则需包含第三方声明。
 */

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];

function fail(msg) {
  failures.push(msg);
  console.error(`[verify-deps] FAIL: ${msg}`);
}

function ok(msg) {
  console.log(`[verify-deps] OK: ${msg}`);
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** 解析 tar（.tgz 经 gunzip 后为 512 字节块 tar）；返回 { name -> Buffer } */
function readTarEntries(tgzBuffer) {
  const tar = zlib.gunzipSync(tgzBuffer);
  const entries = new Map();
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    // 全零块表示归档结束
    if (header.every((b) => b === 0)) break;
    const nameRaw = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const sizeStr = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = parseInt(sizeStr || '0', 8);
    const typeflag = String.fromCharCode(header[156]);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (Number.isFinite(size) && dataEnd <= tar.length) {
      entries.set(nameRaw, tar.subarray(dataStart, dataEnd));
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
    void typeflag;
  }
  return entries;
}

function compareSemver(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] ?? 0) > (pb[i] ?? 0)) return 1;
    if ((pa[i] ?? 0) < (pb[i] ?? 0)) return -1;
  }
  return 0;
}

const pkgPath = path.join(repoRoot, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const xlsxSpec = pkg.dependencies?.xlsx;
if (typeof xlsxSpec !== 'string' || !xlsxSpec.startsWith('file:vendor/xlsx-') || !xlsxSpec.endsWith('.tgz')) {
  fail(`package.json dependencies.xlsx 应指向 vendor/ 本地 tarball，实际为 ${JSON.stringify(xlsxSpec)}`);
} else {
  const vendorRel = xlsxSpec.slice('file:'.length);
  const vendorFile = path.join(repoRoot, vendorRel);
  if (!fs.existsSync(vendorFile)) {
    fail(`vendor 文件不存在：${vendorRel}`);
  } else {
    const buf = fs.readFileSync(vendorFile);
    const actualHash = sha256(buf);
    const readmePath = path.join(repoRoot, 'vendor', 'README.md');
    if (!fs.existsSync(readmePath)) {
      fail('vendor/README.md 不存在');
    } else {
      const readme = fs.readFileSync(readmePath, 'utf8');
      const hashMatch = /SHA-256[^0-9a-f]*([0-9a-f]{64})/i.exec(readme);
      if (!hashMatch) {
        fail('vendor/README.md 缺少 SHA-256 记录');
      } else if (hashMatch[1].toLowerCase() !== actualHash) {
        fail(`vendor SHA-256 不匹配：期望 ${hashMatch[1]}，实际 ${actualHash}`);
      } else {
        ok(`vendor tarball SHA-256 校验通过：${actualHash}`);
      }
      if (!/来源/.test(readme) || !/许可证/.test(readme)) {
        fail('vendor/README.md 缺少来源或许可证说明');
      }
    }

    let entries;
    try {
      entries = readTarEntries(buf);
    } catch (err) {
      fail(`无法解析 vendor tarball：${err instanceof Error ? err.message : String(err)}`);
      entries = null;
    }
    if (entries) {
      const pkgJsonRaw = entries.get('package/package.json');
      if (!pkgJsonRaw) {
        fail('tarball 内缺少 package/package.json');
      } else {
        const inner = JSON.parse(pkgJsonRaw.toString('utf8'));
        if (inner.name !== 'xlsx') fail(`tarball 包名应为 xlsx，实际 ${inner.name}`);
        if (typeof inner.version !== 'string' || compareSemver(inner.version, '0.20.2') < 0) {
          fail(`SheetJS 版本需 >= 0.20.2，实际 ${inner.version}`);
        } else {
          ok(`SheetJS 版本 ${inner.version} (>= 0.20.2)`);
        }
        if (!pkg.dependencies?.xlsx?.includes(inner.version)) {
          fail(`package.json vendor 路径文件名应包含版本 ${inner.version}`);
        }
      }
      if (!entries.has('package/LICENSE')) {
        fail('tarball 内缺少 LICENSE');
      } else {
        const license = entries.get('package/LICENSE').toString('utf8');
        if (!/Apache License/.test(license)) fail('SheetJS LICENSE 不是 Apache License 文本');
        else ok('SheetJS LICENSE（Apache-2.0）存在');
      }
    }
  }
}

if (!fs.existsSync(path.join(repoRoot, 'package-lock.json'))) {
  fail('缺少 package-lock.json');
}

const noticesPath = path.join(repoRoot, 'THIRD_PARTY_NOTICES.md');
if (!fs.existsSync(noticesPath)) {
  fail('缺少 THIRD_PARTY_NOTICES.md');
} else {
  const notices = fs.readFileSync(noticesPath, 'utf8');
  if (!/SheetJS/.test(notices) || !/Apache License/.test(notices)) {
    fail('THIRD_PARTY_NOTICES.md 未包含 SheetJS / Apache 许可声明');
  } else {
    ok('THIRD_PARTY_NOTICES.md 包含 SheetJS Apache-2.0 许可');
  }
}

const distNotices = path.join(repoRoot, 'dist', 'THIRD_PARTY_NOTICES.md');
if (fs.existsSync(path.join(repoRoot, 'dist')) && !fs.existsSync(distNotices)) {
  fail('dist/ 缺少 THIRD_PARTY_NOTICES.md（构建产物需保留第三方许可）');
}

if (failures.length > 0) {
  console.error(`[verify-deps] 共 ${failures.length} 项校验失败`);
  process.exit(1);
}
console.log('[verify-deps] 全部校验通过');
