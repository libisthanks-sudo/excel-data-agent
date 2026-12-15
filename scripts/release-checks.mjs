import fs from 'node:fs';
import path from 'node:path';

/**
 * 发布包生产构建校验（BIGDATA-5）：
 * - dist/ 不允许包含 source map（避免泄露内部路径）；
 * - dist/**\/*.js 不得包含 React 开发构建标记（react.development / jsxDEV）或构建机绝对路径
 *   （/Users/、/home/、C:\Users\、file:// 等）；
 * - dist/index.html 不得包含内联脚本或外部资源引用。
 *
 * 返回问题列表（空数组表示通过），供 scripts/package-release.mjs 与测试共用。
 */
export function validateProductionDist(distDir) {
  const problems = [];
  const walk = (dir) => {
    const files = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) files.push(...walk(p));
      else files.push(p);
    }
    return files;
  };
  if (!fs.existsSync(distDir)) {
    return [`dist directory not found: ${distDir}`];
  }
  const files = walk(distDir);
  for (const file of files) {
    const rel = path.relative(distDir, file);
    if (rel.endsWith('.map')) {
      problems.push(`source map found: ${rel}`);
      continue;
    }
    const ext = path.extname(file).toLowerCase();
    if (!['.js', '.mjs', '.html', '.css'].includes(ext)) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (ext === '.html') {
      if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(text)) problems.push(`inline script found in ${rel}`);
      if (/<script[^>]+src=["']https?:/i.test(text) || /<link[^>]+href=["']https?:/i.test(text)) {
        problems.push(`external resource reference found in ${rel}`);
      }
    }
    if (ext === '.js' || ext === '.mjs') {
      if (/react\.development|react-dom\.development|jsxDEV\b/.test(text)) {
        problems.push(`React development build marker found in ${rel}`);
      }
      if (/[@]license\s+React\s+react\.development\.js/i.test(text)) {
        problems.push(`react.development license banner found in ${rel}`);
      }
      if (/(?:\/Users\/|\/home\/|\/private\/var\/|\/private\/tmp\/)[^\s"'`)]+/.test(text)) {
        problems.push(`absolute source/build path found in ${rel}`);
      }
      if (/(?:file:\/\/\/)?[A-Za-z]:[\\/](?:Users|home|a)[\\/]/.test(text) || /file:\/\/\/(?:Users|home|private)\//.test(text)) {
        problems.push(`absolute windows/file path found in ${rel}`);
      }
    }
    if (ext === '.css') {
      if (/url\(\s*["']?https?:/i.test(text) || /@import\s+["']?https?:/i.test(text)) {
        problems.push(`external CSS resource reference found in ${rel}`);
      }
    }
  }
  return problems;
}
