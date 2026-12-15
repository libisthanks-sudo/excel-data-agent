#!/usr/bin/env node
/**
 * big.js 1M 数值单元格微基准门禁（ADR-003 / nfr.md §2.6）：
 * 1,000,000 个数值单元格的十进制字符串解析 + 列合计/min/max，参考环境门禁 <= 3.0 s。
 * 与 src/core/analyze/stats.ts 的 computeNumericCore 使用相同的 big.js 运算路径
 * （Big.DP = 40、Big.RM = roundHalfUp）。超标时按 ADR-003 回退到列级缩放 BigInt 累加。
 */
import { performance } from 'node:perf_hooks';
import Big from 'big.js';

Big.DP = 40;
Big.RM = Big.roundHalfUp;

const COUNT = 1_000_000;
const THRESHOLD_MS = 3000;

// 确定性生成 1M 个规范十进制字符串（含 2 位小数、负值、大额）
const values = new Array(COUNT);
for (let i = 0; i < COUNT; i += 1) {
  const n = (i % 100003) - 50000;
  values[i] = (n * 7 + (i % 100)) / 100;
}

const start = performance.now();
let sum = new Big(0);
let min = null;
let max = null;
const count = values.length;
for (let i = 0; i < count; i += 1) {
  const raw = String(values[i]);
  const b = new Big(raw);
  sum = sum.plus(b);
  if (min === null || b.lt(min)) min = b;
  if (max === null || b.gt(max)) max = b;
}
const durationMs = performance.now() - start;

const result = {
  cells: COUNT,
  durationMs: Number(durationMs.toFixed(2)),
  cellsPerSecond: Math.round((COUNT / durationMs) * 1000),
  thresholdMs: THRESHOLD_MS,
  passed: durationMs <= THRESHOLD_MS,
  sum: sum.toString(),
  min: min.toString(),
  max: max.toString(),
};

console.log(JSON.stringify(result, null, 2));
if (!result.passed) {
  console.error(`[bench-numeric] 超标：${result.durationMs} ms > ${THRESHOLD_MS} ms，需按 ADR-003 切换列级缩放 BigInt 累加`);
  process.exit(1);
}
