#!/usr/bin/env node
/**
 * 性能与内存基准（nfr.md §2 / test-strategy.md §5.4；T7）：
 * - 使用生产构建 dist/ + 本机静态服务器 + Playwright Chromium；
 * - 对真实行列规模夹具（5/18/20 MB 与长文本形态）测量端到端耗时、阶段 timings、页面 JS 堆峰值、
 *   浏览器进程树 RSS 峰值与崩溃状态；
 * - 输出 tests/perf/report.json 与 tests/perf/latest-summary.md。
 *
 * 用法：
 *   node scripts/perf-bench.mjs [--iterations=3] [--fixtures=perf-5mb-realistic.xlsx,...] [--out=tests/perf/report.json]
 * 前置：先运行 node scripts/gen-fixtures.mjs --perf tests/perf/generated（缺失时脚本自动生成）与 npm run build。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { startServer } from '../server/launch.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const perfDir = path.join(repoRoot, 'tests', 'perf');
const generatedDir = path.join(perfDir, 'generated');

const JS_HEAP_LIMIT_MB = 1024;
const RSS_LIMIT_MB = 2048;
const SLA_5MB_MS = 15_000;
const SLA_20MB_MS = 60_000;
const OPTIMIZE_THRESHOLD_MS = 45_000;

function parseArgs(argv) {
  const args = { iterations: 3, fixtures: null, out: path.join(perfDir, 'report.json') };
  for (const a of argv) {
    if (a.startsWith('--iterations=')) args.iterations = Math.max(1, Number(a.slice('--iterations='.length)) || 3);
    else if (a.startsWith('--fixtures=')) args.fixtures = a.slice('--fixtures='.length).split(',').map((s) => s.trim()).filter(Boolean);
    else if (a.startsWith('--out=')) args.out = path.resolve(a.slice('--out='.length));
  }
  return args;
}

function ensurePrereqs() {
  if (!fs.existsSync(path.join(repoRoot, 'dist', 'index.html'))) {
    console.log('[perf] dist/ 缺失，先执行 npm run build');
    execFileSync('npm', ['run', 'build'], { cwd: repoRoot, stdio: 'inherit', timeout: 120000 });
  }
  const metaPath = path.join(generatedDir, 'metadata.json');
  if (!fs.existsSync(metaPath)) {
    console.log('[perf] 性能夹具缺失，生成到 tests/perf/generated');
    execFileSync(process.execPath, [path.join(repoRoot, 'scripts', 'gen-fixtures.mjs'), '--perf', generatedDir], {
      cwd: repoRoot,
      stdio: 'inherit',
      timeout: 300000,
    });
  }
  return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
}

function runCpuBench() {
  const out = execFileSync(process.execPath, [path.join(repoRoot, 'scripts', 'cpu-bench.mjs'), '--json'], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 60000,
  });
  return JSON.parse(out);
}

function runGuardSmoke() {
  const res = spawnSync('npx', ['vite-node', path.join(repoRoot, 'tests', 'perf', 'guard-smoke.ts'), generatedDir], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 120000,
  });
  if (res.status !== 0) {
    throw new Error(`guard smoke failed: ${res.stderr || res.stdout}`);
  }
  return JSON.parse(res.stdout);
}

/** 采样浏览器进程树 RSS（MB） */
function sampleBrowserRssMb(rootPid) {
  if (!rootPid) return 0;
  const res = spawnSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8', timeout: 5000 });
  if (res.status !== 0) return 0;
  const rows = res.stdout
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p.length === 3)
    .map(([pid, ppid, rss]) => ({ pid: Number(pid), ppid: Number(ppid), rssKb: Number(rss) }));
  const children = new Map();
  for (const r of rows) {
    if (!children.has(r.ppid)) children.set(r.ppid, []);
    children.get(r.ppid).push(r);
  }
  let totalKb = 0;
  const queue = [rootPid];
  const seen = new Set();
  while (queue.length) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    const self = rows.find((r) => r.pid === pid);
    if (self) totalKb += self.rssKb;
    for (const c of children.get(pid) ?? []) queue.push(c.pid);
  }
  return totalKb / 1024;
}

/**
 * Worker target JS 堆采样（CDP 浏览器级会话）：worker 默认没有 Performance 域，
 * 使用 Target.attachToTarget(flatten=false) + Runtime.getHeapUsage 读取 usedSize。
 */
async function createWorkerHeapSampler(browser) {
  const bcdp = await browser.newBrowserCDPSession();
  const workers = new Map();
  let nextMsgId = 1;
  bcdp.on('Target.targetCreated', (ev) => {
    const info = ev.targetInfo;
    if (!info || info.type !== 'worker') return;
    if (workers.has(info.targetId)) return;
    const entry = { sessionId: null, ready: null, msgId: 0, pending: new Map(), lastUsed: 0 };
    workers.set(info.targetId, entry);
    entry.ready = (async () => {
      try {
        const { sessionId } = await bcdp.send('Target.attachToTarget', { targetId: info.targetId, flatten: false });
        entry.sessionId = sessionId;
      } catch {
        entry.sessionId = null;
      }
    })();
  });
  bcdp.on('Target.targetDestroyed', (ev) => {
    workers.delete(ev.targetId);
  });
  bcdp.on('Target.receivedMessageFromTarget', (ev) => {
    for (const entry of workers.values()) {
      if (entry.sessionId !== ev.sessionId) continue;
      try {
        const msg = JSON.parse(ev.message);
        if (msg.id && entry.pending.has(msg.id)) {
          entry.pending.get(msg.id)(msg);
          entry.pending.delete(msg.id);
        }
      } catch {
        /* ignore */
      }
    }
  });
  await bcdp.send('Target.setDiscoverTargets', { discover: true });
  return {
    async poll() {
      let total = 0;
      for (const entry of workers.values()) {
        if (entry.ready) await entry.ready;
        if (!entry.sessionId) continue;
        const id = nextMsgId++;
        const response = await new Promise((resolve) => {
          let done = false;
          const timer = setTimeout(() => {
            if (!done) {
              done = true;
              entry.pending.delete(id);
              resolve(null);
            }
          }, 250);
          entry.pending.set(id, (msg) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve(msg);
          });
          bcdp
            .send('Target.sendMessageToTarget', {
              sessionId: entry.sessionId,
              message: JSON.stringify({ id, method: 'Runtime.getHeapUsage', params: {} }),
            })
            .catch(() => {
              if (!done) {
                done = true;
                clearTimeout(timer);
                resolve(null);
              }
            });
        });
        const used = response?.result?.usedSize;
        if (typeof used === 'number') {
          // 单 worker 当前堆；取本次采样的最新值（多个 worker 时求和）
          total += used;
        } else {
          total += entry.lastUsed ?? 0;
        }
        entry.lastUsed = typeof used === 'number' ? used : entry.lastUsed ?? 0;
      }
      return total;
    },
    async close() {
      try {
        await bcdp.detach();
      } catch {
        /* ignore */
      }
    },
  };
}

async function runIteration(browser, browserPid, baseUrl, iter, fixturePath, fixtureName) {
  const context = await browser.newContext();
  const page = await context.newPage();
  let crashed = false;
  page.on('crash', () => {
    crashed = true;
  });
  await page.addInitScript(() => {
    const Orig = window.Worker;
    if (Orig) {
      const Wrapped = function (url, opts) {
        const w = new Orig(url, opts);
        try {
          w.addEventListener('message', (ev) => {
            const data = ev.data;
            if (data && data.type === 'RESULT') {
              window.__lastTimings = { timings: data.timings, elapsedMs: data.elapsedMs };
            } else if (data && data.type === 'ERROR') {
              window.__lastError = data.error;
            }
          });
        } catch {
          /* ignore */
        }
        return w;
      };
      Wrapped.prototype = Orig.prototype;
      window.Worker = Wrapped;
    }
  });
  const workerChunkLoaded = page.waitForResponse((r) => /excel\.worker-.*\.js$/.test(r.url()), { timeout: 30000 }).catch(() => null);
  await page.goto(`${baseUrl}/`);
  await workerChunkLoaded;

  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');

  let heapPeakBytes = 0;
  let pageHeapPeakBytes = 0;
  let workerHeapPeakBytes = 0;
  let rssPeakMb = 0;
  let sampling = true;
  const workerSampler = await createWorkerHeapSampler(browser);
  const sampler = (async () => {
    while (sampling) {
      try {
        const metrics = await cdp.send('Performance.getMetrics');
        const heap = metrics.metrics.find((m) => m.name === 'JSHeapUsedSize');
        if (heap && heap.value > 0) {
          if (heap.value > pageHeapPeakBytes) pageHeapPeakBytes = heap.value;
        }
      } catch {
        /* page may be closing */
      }
      try {
        const workerHeap = await workerSampler.poll();
        if (workerHeap > workerHeapPeakBytes) workerHeapPeakBytes = workerHeap;
      } catch {
        /* ignore worker sampling errors */
      }
      const pageHeap = await cdp
        .send('Performance.getMetrics')
        .then((m) => m.metrics.find((x) => x.name === 'JSHeapUsedSize')?.value ?? 0)
        .catch(() => 0);
      const combined = pageHeap + workerHeapPeakBytes;
      if (combined > heapPeakBytes) heapPeakBytes = combined;
      const rss = sampleBrowserRssMb(browserPid);
      if (rss > rssPeakMb) rssPeakMb = rss;
      await new Promise((r) => setTimeout(r, 180));
    }
  })();

  const t0 = performance.now();
  await page.getByTestId('file-input').setInputFiles(fixturePath);
  await page.getByTestId('analysis-result').waitFor({ state: 'visible', timeout: 120000 });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(null))));
  const e2eMs = performance.now() - t0;
  const last = await page.evaluate(() => window.__lastTimings ?? null);
  const lastError = await page.evaluate(() => window.__lastError ?? null);

  sampling = false;
  await sampler;
  await workerSampler.close();
  await context.close();
  return {
    iteration: iter + 1,
    fixture: fixtureName,
    e2eMs: Number(e2eMs.toFixed(1)),
    elapsedMs: last?.elapsedMs ?? null,
    timings: last?.timings ?? null,
    mainThreadRenderMs: last?.elapsedMs != null ? Number(Math.max(0, e2eMs - last.elapsedMs).toFixed(1)) : null,
    jsHeapPeakMB: Number((heapPeakBytes / 1024 / 1024).toFixed(1)),
    pageJsHeapPeakMB: Number((pageHeapPeakBytes / 1024 / 1024).toFixed(1)),
    workerJsHeapPeakMB: Number((workerHeapPeakBytes / 1024 / 1024).toFixed(1)),
    browserRssPeakMB: Number(rssPeakMb.toFixed(1)),
    crashed,
    error: lastError,
  };
}

function median(nums) {
  const sorted = [...nums].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function medianOfField(runs, pick) {
  const vals = runs.map(pick).filter((v) => typeof v === 'number');
  if (vals.length === 0) return null;
  return Number(median(vals).toFixed(1));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const metadata = ensurePrereqs();
  const perfMeta = metadata.filter((m) => m.form === 'realistic' || m.form === 'long_text' || m.form === 'longtext');
  const selected = args.fixtures ? perfMeta.filter((m) => args.fixtures.includes(m.fixture)) : perfMeta;
  if (selected.length === 0) {
    console.error('没有匹配的性能夹具');
    process.exit(1);
  }

  const cpuBench = runCpuBench();
  let guardSmoke = [];
  try {
    guardSmoke = runGuardSmoke();
  } catch (err) {
    console.error(`[perf] guard smoke 失败：${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  const handle = await startServer({
    distDir: path.join(repoRoot, 'dist'),
    preferredPort: 0,
    open: false,
    log: () => {},
  });
  const browserServer = await chromium.launchServer({ headless: true });
  const browser = await chromium.connect(browserServer.wsEndpoint());
  const browserPid = browserServer.process()?.pid;
  const report = {
    generatedAt: new Date().toISOString(),
    environment: {
      cpuModel: os.cpus()[0]?.model ?? 'unknown',
      cpuCount: os.cpus().length,
      totalMemMB: Math.round(os.totalmem() / 1024 / 1024),
      os: `${os.type()} ${os.release()} (${os.arch()})`,
      platform: process.platform,
      nodeVersion: process.version,
      chromeVersion: browser.version(),
      referenceBaseline: 'Apple M1 级 8 核 / 16 GB macOS + Chrome 稳定版',
      singleCoreBench: cpuBench,
    },
    thresholds: {
      sla5mbMs: SLA_5MB_MS,
      sla20mbMs: SLA_20MB_MS,
      optimizeWindowMs: OPTIMIZE_THRESHOLD_MS,
      jsHeapLimitMB: JS_HEAP_LIMIT_MB,
      rssLimitMB: RSS_LIMIT_MB,
      guardMaxDecompressedBytes: 200 * 1024 * 1024,
      guardMaxEstimatedCells: 6_000_000,
    },
    guardSmoke,
    fixtures: [],
  };

  const failures = [];
  try {
    for (const meta of selected) {
      const fixturePath = path.join(generatedDir, meta.fixture);
      const runs = [];
      for (let i = 0; i < args.iterations; i += 1) {
        const run = await runIteration(browser, browserPid, handle.url, i, fixturePath, meta.fixture);
        runs.push(run);
        console.log(
          `[perf] ${meta.fixture} #${i + 1}: e2e=${run.e2eMs}ms heap=${run.jsHeapPeakMB}MB rss=${run.browserRssPeakMB}MB crashed=${run.crashed}`,
        );
        if (run.error) failures.push(`${meta.fixture} 运行返回错误：${run.error.code}`);
        if (run.crashed) failures.push(`${meta.fixture} 页面崩溃`);
      }
      const e2eValues = runs.map((r) => r.e2eMs);
      const e2eMedian = median(e2eValues);
      const is5mb = meta.fixture.includes('5mb');
      const isLongText = meta.form === 'long_text';
      const slaMs = is5mb ? SLA_5MB_MS : SLA_20MB_MS;
      const jsHeapPeakMB = Math.max(...runs.map((r) => r.jsHeapPeakMB));
      const pageJsHeapPeakMB = Math.max(...runs.map((r) => r.pageJsHeapPeakMB));
      const workerJsHeapPeakMB = Math.max(...runs.map((r) => r.workerJsHeapPeakMB));
      const rssPeakMB = Math.max(...runs.map((r) => r.browserRssPeakMB));
      const crashed = runs.some((r) => r.crashed);
      const needsOptimization = !isLongText && !is5mb && e2eMedian > OPTIMIZE_THRESHOLD_MS && e2eMedian <= SLA_20MB_MS;
      const exceedsSla = e2eMedian > slaMs;
      if (exceedsSla) failures.push(`${meta.fixture} 端到端中位数 ${e2eMedian.toFixed(1)}ms 超过 SLA ${slaMs}ms`);
      if (jsHeapPeakMB > JS_HEAP_LIMIT_MB) failures.push(`${meta.fixture} JS 堆峰值 ${jsHeapPeakMB}MB 超过 ${JS_HEAP_LIMIT_MB}MB`);
      if (rssPeakMB > RSS_LIMIT_MB) failures.push(`${meta.fixture} RSS 峰值 ${rssPeakMB}MB 超过 ${RSS_LIMIT_MB}MB`);
      const fixtureReport = {
        fixture: meta.fixture,
        form: meta.form,
        rows: meta.rows,
        cols: meta.cols,
        totalCells: meta.totalCells,
        fileBytes: meta.fileBytes,
        decompressedBytes: meta.decompressedBytes,
        sheetCount: meta.sheetCount,
        iterations: runs.length,
        e2eMsMedian: Number(e2eMedian.toFixed(1)),
        e2eMsMin: Number(Math.min(...e2eValues).toFixed(1)),
        e2eMsMax: Number(Math.max(...e2eValues).toFixed(1)),
        timingsMedian: {
          arrayBufferMs: medianOfField(runs, (r) => r.timings?.arrayBufferMs),
          guardMs: medianOfField(runs, (r) => r.timings?.guardMs),
          xlsxReadMs: medianOfField(runs, (r) => r.timings?.xlsxReadMs),
          parseSheetsMs: medianOfField(runs, (r) => r.timings?.parseSheetsMs),
          overviewMs: medianOfField(runs, (r) => r.timings?.overviewMs),
          insightsMs: medianOfField(runs, (r) => r.timings?.insightsMs),
        },
        renderMsMedian: medianOfField(runs, (r) => r.mainThreadRenderMs),
        jsHeapPeakMB,
        pageJsHeapPeakMB,
        workerJsHeapPeakMB,
        browserRssPeakMB: rssPeakMB,
        crashed,
        slaMs,
        slaMet: !exceedsSla,
        needsOptimization,
        runs,
      };
      report.fixtures.push(fixtureReport);
      if (needsOptimization) {
        console.log(`[perf] ${meta.fixture} 进入 45–60 s 优化路径（中位数 ${e2eMedian.toFixed(1)}ms），需记录并复测`);
      }
    }
  } finally {
    try {
      await browser.close();
    } catch {
      /* ignore */
    }
    try {
      await browserServer.close();
    } catch {
      /* ignore */
    }
    await handle.close();
  }

  const numericBench = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'bench-numeric.mjs')], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 60000,
  });
  report.numericBench1MCells = numericBench.status === 0 ? JSON.parse(numericBench.stdout) : { passed: false, raw: numericBench.stdout };

  report.summary = {
    allPassed: failures.length === 0,
    failures,
  };

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`);

  const lines = [
    '# 性能与内存基准摘要',
    '',
    `生成时间：${report.generatedAt}`,
    `环境：${report.environment.cpuModel} / ${report.environment.cpuCount} 核 / ${report.environment.totalMemMB} MB / ${report.environment.os} / Chrome ${report.environment.chromeVersion} / Node ${report.environment.nodeVersion}`,
    `单核基准分：${report.environment.singleCoreBench.singleCoreScore}`,
    '',
    '| 夹具 | 形态 | 行×列 | 单元格 | 文件 MiB | 解压 MiB | 端到端中位数 (ms) | 最小/最大 (ms) | JS 堆峰值 (MB) | RSS 峰值 (MB) | 崩溃 | SLA | 优化路径 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...report.fixtures.map(
      (f) =>
        `| ${f.fixture} | ${f.form} | ${f.rows}×${f.cols} | ${f.totalCells} | ${(f.fileBytes / 1024 / 1024).toFixed(2)} | ${(f.decompressedBytes / 1024 / 1024).toFixed(2)} | ${f.e2eMsMedian} | ${f.e2eMsMin}/${f.e2eMsMax} | ${f.jsHeapPeakMB} | ${f.browserRssPeakMB} | ${f.crashed} | ${f.slaMet ? '通过' : '未通过'} | ${f.needsOptimization ? '是（需记录并复测）' : '否'} |`,
    ),
    '',
    `结论：${failures.length === 0 ? '全部通过' : `存在失败：${failures.join('；')}`}`,
    '',
  ];
  fs.writeFileSync(path.join(perfDir, 'latest-summary.md'), `${lines.join('\n')}\n`);

  console.log(`[perf] 报告已写入 ${path.relative(repoRoot, args.out)}`);
  if (failures.length > 0) {
    console.error(`[perf] 失败项：\n- ${failures.join('\n- ')}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
