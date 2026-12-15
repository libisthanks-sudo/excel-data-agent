import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { expected, expectInsights, expectResult, installPrivacyProbes, readProbes, uploadFixture } from './helpers';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'excel-data-agent-e2e-'));

test.afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test.beforeEach(async ({ page }) => {
  await installPrivacyProbes(page);
});

test.describe('AC1/AC2/AC13：主流程、概览、洞察与数值格式', () => {
  test('AC1 上传样例：概览字段与 3 条洞察与独立期望一致', async ({ page }) => {
    await page.goto('/');
    await uploadFixture(page, 'ac1-sales-1000.xlsx');
    await expectResult(page);

    await expect(page.getByTestId('result-file-info')).toContainText('ac1-sales-1000.xlsx');
    await expect(page.getByTestId('sheet-name')).toHaveText('Sheet：销售明细');
    const meta = page.getByTestId('sheet-meta');
    await expect(meta).toContainText('识别到的表头行：1 行');
    await expect(meta).toContainText('数据行数：1000');
    await expect(meta).toContainText('列数：10');
    await expect(meta).toContainText('已跳过 0 行空行');

    const exp = expected['ac1-sales-1000.xlsx'].sheets[0];
    await expectInsights(page, exp.insights);
    // 洞察不含价值判断
    const texts = await page.getByTestId('insight-item').allTextContents();
    for (const t of texts) {
      expect(t).not.toContain('表现最好');
      expect(t.startsWith('[销售明细] ')).toBe(true);
    }

    // 列名与推断类型
    const table = page.getByTestId('column-table');
    await expect(table).toContainText('日期');
    await expect(table).toContainText('销售额');
    const salesRow = page.locator('[data-testid^="column-row-"]').filter({ hasText: '销售额' }).first();
    await expect(salesRow).toContainText('数值');
    await expect(salesRow).toContainText('548,575.00'); // 合计（2 位小数 + 千分位）
    await expect(salesRow).toContainText('548.58'); // 均值 ROUND_HALF_UP
    await expect(salesRow).toContainText('参与统计行数：1000 行');

    // 文本列 Top3 占比 1 位小数
    const regionRow = page.locator('[data-testid^="column-row-"]').filter({ hasText: '区域' }).first();
    await expect(regionRow).toContainText('25.0%');

    const probes = await readProbes(page);
    expect(probes.violations).toEqual([]);
    expect(probes.storageCalls).toEqual([]);
  });

  test('AC13 + AC18 + 负数占比：数字格式与 —（无 %）', async ({ page }) => {
    await page.goto('/');
    await uploadFixture(page, 'ac18-empty-d1.xlsx');
    await expectResult(page);
    await expectInsights(page, expected['ac18-empty-d1.xlsx'].sheets[0].insights);
    const insightTexts = await page.getByTestId('insight-item').allTextContents();
    expect(insightTexts[0]).toContain('373,560.00');
    expect(insightTexts[0]).toContain('25.0%');
    expect(insightTexts[1]).toContain('整体合计 1,495,150.00');

    await page.goto('/');
    await uploadFixture(page, 'totalm-negative.xlsx');
    await expectResult(page);
    await expectInsights(page, expected['totalm-negative.xlsx'].sheets[0].insights);
    const neg = await page.getByTestId('insight-item').first().textContent();
    expect(neg).toContain('—');
    expect(neg).not.toContain('—%');
    expect(neg).not.toContain('NaN');
  });
});

test.describe('AC3a/AC3b/AC4：缺失与非数值洞察及概览警示', () => {
  test('AC3a 缺失 5%：洞察 3 为缺失提示，概览显示空值数', async ({ page }) => {
    await page.goto('/');
    await uploadFixture(page, 'ac3a-missing-5pct.xlsx');
    await expectResult(page);
    await expectInsights(page, expected['ac3a-missing-5pct.xlsx'].sheets[0].insights);
    await expect(page.getByTestId('insight-item').nth(2)).toHaveText('[销售明细] 备注：缺失 50 行，占 5.0%（总 1000 行）—— 数据完整性需关注');
    const remarkRow = page.locator('[data-testid^="column-row-"]').filter({ hasText: '备注' }).first();
    await expect(remarkRow).toContainText('50（5.0%）');
  });

  test('AC3b 缺失 4.9%：不占洞察名额，仅概览展示', async ({ page }) => {
    await page.goto('/');
    await uploadFixture(page, 'ac3b-missing-lt5pct.xlsx');
    await expectResult(page);
    await expectInsights(page, expected['ac3b-missing-lt5pct.xlsx'].sheets[0].insights);
    await expect(page.getByTestId('warning-MISSING_RATE_HIGH')).toHaveCount(0);
    const remarkRow = page.locator('[data-testid^="column-row-"]').filter({ hasText: '备注' }).first();
    await expect(remarkRow).toContainText('49（4.9%）');
  });

  test('AC4 混入 10 个非数值：警示与洞察 3b，参与统计行数 990', async ({ page }) => {
    await page.goto('/');
    await uploadFixture(page, 'ac4-nonnumeric-10.xlsx');
    await expectResult(page);
    await expectInsights(page, expected['ac4-nonnumeric-10.xlsx'].sheets[0].insights);
    await expect(page.getByTestId('warning-MIXED_NON_NUMERIC')).toContainText('销售额：含 10 个非数值内容（如 N/A、—），未计入统计');
    const salesRow = page.locator('[data-testid^="column-row-"]').filter({ hasText: '销售额' }).first();
    await expect(salesRow).toContainText('参与统计行数：990 行');
  });

  test('AC3+AC4 叠加：洞察 3 缺失胜出，非数值仅在概览警示', async ({ page }) => {
    await page.goto('/');
    await uploadFixture(page, 'ac3-ac4-combined.xlsx');
    await expectResult(page);
    await expectInsights(page, expected['ac3-ac4-combined.xlsx'].sheets[0].insights);
    await expect(page.getByTestId('insight-item').nth(2)).toContainText('缺失 50 行');
    await expect(page.getByTestId('warning-MIXED_NON_NUMERIC')).toBeVisible();
  });
});

test.describe('AC5：表头异常与重新解析', () => {
  test('单格标题样例：提示表头异常；选择第 2 行重新解析后警示消失且统计正确', async ({ page }) => {
    await page.goto('/');
    await uploadFixture(page, 'ac5-title-row.xlsx');
    await expectResult(page);
    await expect(page.getByTestId('warning-HEADER_ANOMALY')).toContainText('疑似表头识别异常');
    await expect(page.getByTestId('warning-HEADER_ANOMALY')).toContainText('第 1 行');

    await page.getByTestId('header-row-select').selectOption('2');
    await page.getByTestId('reparse-button').click();
    await expect(page.getByTestId('analysis-result')).toBeVisible();
    await expect(page.getByTestId('warning-HEADER_ANOMALY')).toHaveCount(0);
    await expect(page.getByTestId('sheet-meta')).toContainText('识别到的表头行：2 行');
    const reparseExpected = expected['ac5-title-row.xlsx'].reparseHeaderRow2;
    await expectInsights(page, reparseExpected.insights);
    await expect(page.getByTestId('column-table')).toContainText('区域');
  });

  test('说明行样例与数值标题行均提示表头异常；ac5 说明行重新解析正确', async ({ page }) => {
    await page.goto('/');
    await uploadFixture(page, 'ac5-description-row.xlsx');
    await expectResult(page);
    await expect(page.getByTestId('warning-HEADER_ANOMALY')).toBeVisible();
    await page.getByTestId('header-row-select').selectOption('2');
    await page.getByTestId('reparse-button').click();
    await expectResult(page);
    await expect(page.getByTestId('warning-HEADER_ANOMALY')).toHaveCount(0);
    await expectInsights(page, expected['ac5-description-row.xlsx'].reparseHeaderRow2.insights);

    await page.goto('/');
    await uploadFixture(page, 'ac5-numeric-header.xlsx');
    await expectResult(page);
    await expect(page.getByTestId('warning-HEADER_ANOMALY')).toContainText('疑似表头识别异常');
  });
});

test.describe('AC6/AC8：多 Sheet 与空数据', () => {
  test('AC6 多 Sheet 独立概览与洞察，标注各自来源 Sheet', async ({ page }) => {
    await page.goto('/');
    await uploadFixture(page, 'ac6-multi-sheet.xlsx');
    await expectResult(page);
    await expect(page.getByTestId('sheet-card-0')).toBeVisible();
    await expect(page.getByTestId('sheet-card-1')).toBeVisible();
    await expect(page.getByTestId('sheet-card-0')).toContainText('销售A');
    await expect(page.getByTestId('sheet-card-1')).toContainText('销售B');
    const card0Texts = await page.getByTestId('sheet-card-0').getByTestId('insight-item').allTextContents();
    expect(card0Texts).toEqual(expected['ac6-multi-sheet.xlsx'].sheets[0].insights);
    const card1Texts = await page.getByTestId('sheet-card-1').getByTestId('insight-item').allTextContents();
    expect(card1Texts).toEqual(expected['ac6-multi-sheet.xlsx'].sheets[1].insights);
    expect(card0Texts[0].startsWith('[销售A]')).toBe(true);
    expect(card1Texts[0].startsWith('[销售B]')).toBe(true);
  });

  test('AC8 空工作簿错误、仅表头无数据、多 Sheet 中空 Sheet 标注无数据', async ({ page }) => {
    await page.goto('/');
    await uploadFixture(page, 'ac8-empty-workbook.xlsx');
    await expect(page.getByTestId('error-panel')).toBeVisible();
    await expect(page.getByTestId('error-message')).toContainText('没有任何数据');
    await expect(page.getByTestId('analysis-result')).toHaveCount(0);

    await page.goto('/');
    await uploadFixture(page, 'ac8-header-only.xlsx');
    await expectResult(page);
    await expect(page.getByTestId('no-data-text')).toHaveText('无数据');
    await expect(page.getByTestId('column-table')).toHaveCount(0);
    await expect(page.getByTestId('empty-column-badge')).toHaveCount(0);
    await expect(page.getByTestId('insight-item')).toHaveCount(0);
    await expect(page.getByTestId('no-insight-text')).toHaveCount(0);

    await page.goto('/');
    await uploadFixture(page, 'ac8-empty-sheet-multi.xlsx');
    await expectResult(page);
    await expect(page.getByTestId('sheet-card-0').getByTestId('insight-item').first()).toBeVisible();
    await expect(page.getByTestId('sheet-card-1').getByTestId('no-data-text')).toHaveText('无数据');
    await expect(page.getByTestId('sheet-card-1').getByTestId('column-table')).toHaveCount(0);
  });
});

test.describe('AC7/AC9：非法文件与超限', () => {
  test('非 Excel / 损坏 / 加密 / 0 字节：明确错误提示与下一步指引，不展示分析结果', async ({ page }) => {
    await page.goto('/');
    await uploadFixture(page, 'ac7-not-excel.txt');
    await expect(page.getByTestId('error-panel')).toBeVisible();
    await expect(page.getByTestId('error-message')).toContainText('.xlsx');
    await expect(page.getByTestId('retry-button')).toHaveCount(0);
    await expect(page.getByTestId('analysis-result')).toHaveCount(0);

    for (const [file, expectText] of [
      ['ac7-corrupt.xlsx', '损坏'],
      ['ac7-corrupt-deflate.xlsx', '损坏'],
      ['ac7-encrypted.xlsx', '已加密'],
      ['ac7-empty.xlsx', '文件内容为空'],
    ] as const) {
      await page.goto('/');
      await uploadFixture(page, file);
      await expect(page.getByTestId('error-panel')).toBeVisible();
      await expect(page.getByTestId('error-message')).toContainText(expectText);
      await expect(page.getByTestId('retry-button')).toHaveCount(0);
      await expect(page.getByTestId('analysis-result')).toHaveCount(0);
      await expect(page.getByTestId('column-table')).toHaveCount(0);
    }
  });

  test('AC9 超过 20 MB：上传前报错并建议拆分，不进入处理', async ({ page }) => {
    const bigPath = path.join(tmpDir, 'over-20mb.xlsx');
    fs.writeFileSync(bigPath, Buffer.alloc(21 * 1024 * 1024, 0x41));
    await page.goto('/');
    await page.getByTestId('file-input').setInputFiles(bigPath);
    await expect(page.getByTestId('error-panel')).toBeVisible();
    await expect(page.getByTestId('error-message')).toContainText('超过 20 MB 上限');
    await expect(page.getByTestId('error-message')).toContainText('拆分');
    await expect(page.getByTestId('analysis-result')).toHaveCount(0);
    await expect(page.getByTestId('phase-progress')).toHaveCount(0);
  });
});

test.describe('AC10/AC11/AC14/AC15：阶段反馈、超时与失败、重置与刷新', () => {
  test('AC10 阶段状态依次可见（含等待提示），无部分结果', async ({ page }) => {
    // 延迟 Worker chunk 加载，让阶段进度可见
    await page.route(/excel\.worker-.*\.js$/, async (route) => {
      await new Promise((r) => setTimeout(r, 800));
      await route.continue();
    });
    await page.goto('/');
    await page.evaluate(() => {
      const log: Array<{ id: string; status: string; label: string }> = [];
      (window as any).__phaseLog = log;
      const record = () => {
        document.querySelectorAll('[data-testid^="phase-"]').forEach((el) => {
          const id = el.getAttribute('data-testid') ?? '';
          const status = el.getAttribute('data-status') ?? '';
          const label = el.textContent ?? '';
          const last = log[log.length - 1];
          if (!last || last.id !== id || last.status !== status) log.push({ id, status, label });
        });
      };
      const observer = new MutationObserver(record);
      observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-status'] });
      record();
    });
    await uploadFixture(page, 'ac1-sales-1000.xlsx');
    await expect(page.getByTestId('phase-progress')).toBeVisible();
    await expect(page.getByTestId('wait-hint')).toContainText('文件越大处理时间越长');
    await expect(page.getByTestId('phase-read')).toBeVisible();
    await expectResult(page);
    const log = await page.evaluate(() => (window as any).__phaseLog as Array<{ id: string; status: string; label: string }>);
    for (const id of ['phase-read', 'phase-parse_sheet-0', 'phase-overview', 'phase-insights']) {
      expect(log.some((e) => e.id === id && (e.status === 'running' || e.status === 'done')), `${id} in ${JSON.stringify(log)}`).toBe(true);
    }
    expect(log.some((e) => e.id === 'phase-parse_sheet-0' && e.label.includes('解析 Sheet 1/1'))).toBe(true);
  });

  test('AC10/AC14 失败注入：Worker 崩溃显示 WORKER_FAILED 与重试入口，无部分结果', async ({ page }) => {
    await page.addInitScript(() => {
      class FailingWorker {
        onmessage: ((ev: MessageEvent) => void) | null = null;
        onerror: ((ev: Event) => void) | null = null;
        onmessageerror: ((ev: MessageEvent) => void) | null = null;
        postMessage() {
          queueMicrotask(() => this.onerror?.(new Event('error')));
        }
        terminate() {}
      }
      (window as any).Worker = FailingWorker;
    });
    await page.goto('/');
    await uploadFixture(page, 'ac1-sales-1000.xlsx');
    await expect(page.getByTestId('error-panel')).toBeVisible();
    await expect(page.getByTestId('error-message')).toContainText('处理过程中发生意外错误，请重试');
    await expect(page.getByTestId('retry-button')).toBeVisible();
    await expect(page.getByTestId('analysis-result')).toHaveCount(0);
    await expect(page.getByTestId('column-table')).toHaveCount(0);
  });

  test('AC10/AC14 90 秒硬超时：中止处理、显示超时错误与重试入口、保留文件可重试、无部分结果', async ({ page }) => {
    await page.addInitScript(() => {
      class SilentWorker {
        onmessage: ((ev: MessageEvent) => void) | null = null;
        onerror: ((ev: Event) => void) | null = null;
        onmessageerror: ((ev: MessageEvent) => void) | null = null;
        postMessage() {
          /* 永不返回：模拟超时 */
        }
        terminate() {}
      }
      (window as any).Worker = SilentWorker;
    });
    await page.clock.install();
    await page.goto('/');
    await uploadFixture(page, 'ac1-sales-1000.xlsx');
    await expect(page.getByTestId('phase-progress')).toBeVisible();
    await page.clock.fastForward(90_000);
    await expect(page.getByTestId('error-panel')).toBeVisible();
    await expect(page.getByTestId('error-message')).toContainText('处理超时（超过 90 秒）');
    await expect(page.getByTestId('retry-button')).toBeVisible();
    await expect(page.getByTestId('analysis-result')).toHaveCount(0);
    // 重试复用同一 File（不回到上传页，不重新选择文件）
    await page.getByTestId('retry-button').click();
    await expect(page.getByTestId('phase-progress')).toBeVisible();
    await expect(page.getByTestId('processing-file-name')).toContainText('ac1-sales-1000.xlsx');
  });

  test('AC11 重新开始：处理中/结果页均先确认；取消保持；确认清空并显示 Toast；处理中取消不影响当前处理', async ({ page }) => {
    await page.route(/excel\.worker-.*\.js$/, async (route) => {
      await new Promise((r) => setTimeout(r, 1200));
      await route.continue();
    });
    await page.goto('/');
    await uploadFixture(page, 'ac1-sales-1000.xlsx');
    await expect(page.getByTestId('phase-progress')).toBeVisible();
    // 处理中取消
    await page.getByTestId('restart-button').click();
    await expect(page.getByTestId('confirm-dialog')).toContainText('将清除当前数据，是否继续？');
    await page.getByTestId('confirm-cancel').click();
    await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);
    await expectResult(page);
    await expect(page.getByTestId('sheet-card-0')).toBeVisible();
    // 结果页确认清除
    await page.getByTestId('restart-button').click();
    await page.getByTestId('confirm-ok').click();
    await expect(page.getByTestId('upload-area')).toBeVisible();
    await expect(page.getByTestId('toast')).toHaveText('已清除 / 已重新开始');
    await expect(page.getByTestId('analysis-result')).toHaveCount(0);
    await expect(page.getByText('[销售明细] 区域')).toHaveCount(0);
  });

  test('AC11 处理中确认清除：中止处理且旧结果不再出现', async ({ page }) => {
    await page.route(/excel\.worker-.*\.js$/, async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    await page.goto('/');
    await uploadFixture(page, 'ac1-sales-1000.xlsx');
    await expect(page.getByTestId('phase-progress')).toBeVisible();
    await page.getByTestId('restart-button').click();
    await page.getByTestId('confirm-ok').click();
    await expect(page.getByTestId('upload-area')).toBeVisible();
    await expect(page.getByTestId('toast')).toHaveText('已清除 / 已重新开始');
    await page.waitForTimeout(2000);
    await expect(page.getByTestId('analysis-result')).toHaveCount(0);
  });

  test('AC15 刷新后为空白初始页，无旧结果残留、无持久化写入', async ({ page }) => {
    await page.goto('/');
    await uploadFixture(page, 'ac1-sales-1000.xlsx');
    await expectResult(page);
    const before = await readProbes(page);
    expect(before.storageCalls).toEqual([]);
    await page.reload();
    await expect(page.getByTestId('upload-area')).toBeVisible();
    await expect(page.getByTestId('analysis-result')).toHaveCount(0);
    await expect(page.getByTestId('restart-button')).toHaveCount(0);
    await expect(page.getByText('ac1-sales-1000.xlsx')).toHaveCount(0);
    const after = await readProbes(page);
    expect(after.storageCalls).toEqual([]);
  });
});

test.describe('AC12 隐私与离线（Worker chunk 预加载）', () => {
  test('页面加载后切换离线仍可完整处理；零外部请求；Worker 响应头带 CSP；零存储调用与 CSP 违规', async ({ page, context }) => {
    const requests: Array<{ url: string; method: string }> = [];
    const baseURL = 'http://127.0.0.1:4173';
    await context.route('**/*', async (route) => {
      const req = route.request();
      requests.push({ url: req.url(), method: req.method() });
      if (!req.url().startsWith(baseURL)) {
        await route.abort();
      } else {
        await route.continue();
      }
    });

    const workerResponsePromise = page.waitForResponse((res) => /excel\.worker-.*\.js$/.test(res.url()));
    await page.goto('/');
    const workerResponse = await workerResponsePromise;
    expect(workerResponse.status()).toBe(200);
    const headers = workerResponse.headers();
    expect(headers['content-security-policy']).toContain("connect-src 'none'");
    expect(headers['content-security-policy']).toContain("worker-src 'self'");
    expect(headers['content-security-policy']).toContain("default-src 'self'");

    // 页面资源与 Worker chunk 均已加载后切换离线
    await context.setOffline(true);
    await uploadFixture(page, 'ac1-sales-1000.xlsx');
    await expectResult(page);
    await expectInsights(page, expected['ac1-sales-1000.xlsx'].sheets[0].insights);
    await context.setOffline(false);

    // 请求白名单：仅同源 127.0.0.1 静态 GET
    expect(requests.length).toBeGreaterThan(0);
    for (const r of requests) {
      expect(r.url.startsWith(baseURL), `non-local request: ${r.url}`).toBe(true);
      expect(r.method).toBe('GET');
    }
    const probes = await readProbes(page);
    expect(probes.violations).toEqual([]);
    expect(probes.storageCalls).toEqual([]);
  });

  test('POST 静态服务器返回 405（无上传接口）', async ({ request }) => {
    const res = await request.post('http://127.0.0.1:4173/');
    expect(res.status()).toBe(405);
  });
});

test.describe('AC16/AC17/AC19/AC20：边界规则 E2E', () => {
  test('AC16 空列口径（方案 B）：跳过无列名空列提示、命名空列计入列数并标空列、忽略格式空尾列', async ({ page }) => {
    await page.goto('/');
    await uploadFixture(page, 'ac16-empty-cols.xlsx');
    await expectResult(page);
    const card = page.getByTestId('sheet-card-0');
    await expect(card.getByTestId('sheet-meta')).toContainText('列数：4');
    await expect(card.getByTestId('sheet-meta')).toContainText('已跳过 1 列无列名空列');
    await expect(card.getByTestId('empty-column-badge')).toHaveText('空列');
    await expect(card.getByTestId('warning-EMPTY_COLUMN')).toContainText('备注：空列');
    const exp = expected['ac16-empty-cols.xlsx'].sheets[0];
    await expectInsights(page, exp.insights);
    // 命名空列不进入洞察 3a
    const texts = await card.getByTestId('insight-item').allTextContents();
    expect(texts.some((t) => t.includes('缺失'))).toBe(false);
  });

  test('AC17 纯文本无指标列：仅 1 条类别分布兜底，命名空列/缺失仅在概览', async ({ page }) => {
    await page.goto('/');
    await uploadFixture(page, 'ac17-text-only.xlsx');
    await expectResult(page);
    await expectInsights(page, ['[Sheet1] 区域：出现次数最多的是「华东」（10 行，占 50.0%）—— 类别分布']);
    await expect(page.getByTestId('warning-EMPTY_COLUMN')).toContainText('空列');
    const remarkRow = page.locator('[data-testid^="column-row-"]').filter({ hasText: '备注' }).first();
    await expect(remarkRow).toContainText('2（10.0%）');
  });

  test('AC19 仅成本/利润率/单价与仅利润率列：不输出数值洞察；无维度显示未识别文案', async ({ page }) => {
    for (const file of ['ac19-region-cost.xlsx', 'ac19-region-ratio.xlsx', 'ac19-region-price.xlsx']) {
      await page.goto('/');
      await uploadFixture(page, file);
      await expectResult(page);
      const texts = await page.getByTestId('insight-item').allTextContents();
      expect(texts, file).toHaveLength(1);
      expect(texts[0], file).toContain('类别分布');
      expect(texts[0], file).not.toContain('合计');
      expect(texts[0], file).not.toContain('均值');
      expect(texts[0], file).not.toContain('表现最好');
    }
    await page.goto('/');
    await uploadFixture(page, 'ac19-ratio-only.xlsx');
    await expectResult(page);
    await expect(page.getByTestId('no-insight-text')).toHaveText('未识别到可汇总的数值指标或可分组维度，仅展示概览');
    await expect(page.getByTestId('insight-item')).toHaveCount(0);
  });

  test('AC20 仅数值列：仅输出洞察 2 一条，页面正常展示', async ({ page }) => {
    await page.goto('/');
    await uploadFixture(page, 'ac20-numeric-only.xlsx');
    await expectResult(page);
    await expectInsights(page, ['[Sheet1] 销售额：整体合计 1,000.00，均值 250.00，参与统计 4 行 —— 整体规模']);
    await expect(page.getByTestId('column-table')).toBeVisible();
    await expect(page.getByTestId('error-panel')).toHaveCount(0);
  });

  test('重复列名：概览与洞察展示带列字母的 displayName', async ({ page }) => {
    await page.goto('/');
    await uploadFixture(page, 'dup-columns.xlsx');
    await expectResult(page);
    await expect(page.getByTestId('column-table')).toContainText('销售额（C列）');
    await expect(page.getByTestId('column-table')).toContainText('销售额（F列）');
    await expectInsights(page, expected['dup-columns.xlsx'].sheets[0].insights);
  });
});
