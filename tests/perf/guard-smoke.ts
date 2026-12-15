/**
 * 护栏冒烟（评审 P2-5）：对真实性能夹具执行解析前护栏，核对解压字节/估算单元格是否在阈值内，
 * 防止合法 20 MB 销售表被 FILE_TOO_COMPLEX 误杀；输出 JSON 供 perf-bench 汇总进 report.json。
 * 运行：npx vite-node tests/perf/guard-smoke.ts [generatedDir]
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  guardWorkbook,
  MAX_BOUNDING_CELLS,
  MAX_DECOMPRESSED_BYTES,
  MAX_ESTIMATED_CELLS,
} from '../../src/core/parse/guard';
import { AppError } from '../../src/core/errors';

const dir = path.resolve(process.argv[2] ?? path.join(process.cwd(), 'tests', 'perf', 'generated'));
const metaPath = path.join(dir, 'metadata.json');
if (!fs.existsSync(metaPath)) {
  console.error(`metadata.json not found in ${dir}; run node scripts/gen-fixtures.mjs --perf ${dir}`);
  process.exit(1);
}
const metadata = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Array<Record<string, unknown>>;
const results: Array<Record<string, unknown>> = [];
let failed = false;
for (const meta of metadata) {
  const fixture = String(meta.fixture);
  if (meta.form === 'oversize') continue;
  const filePath = path.join(dir, fixture);
  const buf = fs.readFileSync(filePath);
  const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  const started = performance.now();
  try {
    const res = guardWorkbook(bytes);
    const elapsedMs = Number((performance.now() - started).toFixed(2));
    results.push({
      fixture,
      passed: true,
      container: res.container,
      decompressedBytes: res.decompressedBytes,
      estimatedCells: res.estimatedCells,
      boundingCells: res.boundingCells,
      guardMs: elapsedMs,
      metadataFileBytes: meta.fileBytes,
      metadataDecompressedBytes: meta.decompressedBytes,
      thresholds: {
        maxDecompressedBytes: MAX_DECOMPRESSED_BYTES,
        maxEstimatedCells: MAX_ESTIMATED_CELLS,
        maxBoundingCells: MAX_BOUNDING_CELLS,
      },
    });
  } catch (err) {
    failed = true;
    results.push({
      fixture,
      passed: false,
      error: err instanceof AppError ? `${err.code}: ${err.detail ?? err.message}` : String(err),
    });
  }
}
console.log(JSON.stringify(results, null, 2));
if (failed) process.exit(1);
