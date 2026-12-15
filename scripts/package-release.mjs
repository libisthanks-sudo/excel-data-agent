#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateProductionDist } from './release-checks.mjs';

/**
 * 组装预构建发布包 release/excel-data-agent/（ADR-006）：
 * 包含 dist/、server/serve.mjs、server/launch.mjs、start.command、start.bat、
 * 启动说明.txt、THIRD_PARTY_NOTICES.md；无需 npm install / 构建 / 网络。
 */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(repoRoot, 'dist');
const releaseDir = path.join(repoRoot, 'release', 'excel-data-agent');

if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  console.error('未找到 dist/index.html，请先运行 npm run build');
  process.exit(1);
}
// BIGDATA-5：发布包只允许来自 React 生产构建（无 react.development/jsxDEV、无绝对路径、无 source map）
const distProblems = validateProductionDist(distDir);
if (distProblems.length > 0) {
  console.error('dist/ 未通过生产构建校验，拒绝生成发布包：');
  for (const p of distProblems) console.error(`  - ${p}`);
  console.error('请使用 npm run build（生产模式）重新构建后再执行 npm run release。');
  process.exit(1);
}

fs.rmSync(releaseDir, { recursive: true, force: true });
fs.mkdirSync(path.join(releaseDir, 'server'), { recursive: true });
fs.cpSync(distDir, path.join(releaseDir, 'dist'), { recursive: true });

for (const file of ['serve.mjs', 'launch.mjs']) {
  fs.copyFileSync(path.join(repoRoot, 'server', file), path.join(releaseDir, 'server', file));
}
for (const file of ['start.command', 'start.bat', '启动说明.txt', 'THIRD_PARTY_NOTICES.md']) {
  const src = path.join(repoRoot, file);
  if (!fs.existsSync(src)) {
    console.error(`缺少发布包文件：${file}`);
    process.exit(1);
  }
  const dest = path.join(releaseDir, file);
  if (/\.(bat|cmd)$/i.test(file)) {
    // BIGDATA-8：Windows 批处理确定性规范化为 CRLF，不依赖工作区是否已应用 .gitattributes
    // （干净检出/不同平台/直接打包 LF 源码时产物完全一致）。
    const text = fs.readFileSync(src, 'utf8').replace(/\r\n|\r|\n/g, '\r\n');
    fs.writeFileSync(dest, text, 'utf8');
  } else {
    fs.copyFileSync(src, dest);
  }
}
if (process.platform !== 'win32') fs.chmodSync(path.join(releaseDir, 'start.command'), 0o755);

// 发布包不包含 node_modules/源码/测试/设计文档
const forbidden = ['node_modules', 'src', 'tests', 'scripts', 'design', 'package.json', 'package-lock.json'];
const leftovers = forbidden.filter((f) => fs.existsSync(path.join(releaseDir, f)));
if (leftovers.length > 0) {
  console.error(`发布包包含不应存在的文件：${leftovers.join(', ')}`);
  process.exit(1);
}

const size = (() => {
  let total = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else total += fs.statSync(p).size;
    }
  };
  walk(releaseDir);
  return total;
})();

console.log(`发布包已生成：${path.relative(repoRoot, releaseDir)}（${(size / 1024 / 1024).toFixed(2)} MiB）`);
