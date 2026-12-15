#!/usr/bin/env node
/**
 * 固定确定性单核 CPU 基准（写入 tests/perf/report.json 的 singleCoreScore）。
 * 使用整型运算循环（不依赖 JIT 随机优化行为，跨次运行结果稳定）。
 */
import os from 'node:os';
import { performance } from 'node:perf_hooks';

const ITERATIONS = 2_000_000;

function workload(n) {
  let acc = 0;
  let x = 123456789;
  for (let i = 0; i < n; i += 1) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    acc = (acc + (x % 97)) | 0;
  }
  return acc;
}

const start = performance.now();
const checksum = workload(ITERATIONS);
const durationMs = performance.now() - start;
const singleCoreScore = Math.round((ITERATIONS / durationMs) * 1000);

const result = {
  iterations: ITERATIONS,
  durationMs: Number(durationMs.toFixed(2)),
  singleCoreScore,
  checksum,
  cpuModel: os.cpus()[0]?.model ?? 'unknown',
  cpuCount: os.cpus().length,
  totalMemBytes: os.totalmem(),
  platform: process.platform,
  arch: process.arch,
  nodeVersion: process.version,
};

if (process.argv.includes('--json')) {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} else {
  console.log(JSON.stringify(result));
}
