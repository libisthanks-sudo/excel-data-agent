import { describe, expect, it } from 'vitest';
import {
  formatCount,
  formatMean,
  formatNumber,
  formatPercentRatio,
  formatRatioPercent,
} from '../../src/core/format/numbers';

describe('format/numbers（AC13 / P2-1 方案 B：比例函数返回纯数值）', () => {
  it('formatNumber: 2 位小数 + 千分位 + ROUND_HALF_UP', () => {
    expect(formatNumber('1280500')).toBe('1,280,500.00');
    expect(formatNumber('3940')).toBe('3,940.00');
    expect(formatNumber('-1234.5')).toBe('-1,234.50');
    expect(formatNumber('1.005')).toBe('1.01');
    expect(formatNumber('-1.005')).toBe('-1.01');
    expect(formatNumber('2.675')).toBe('2.68');
    expect(formatNumber('0.004')).toBe('0.00');
    expect(formatNumber('-0.004')).toBe('0.00');
    expect(formatNumber('-0.005')).toBe('-0.01');
    expect(formatNumber('999999999999.995')).toBe('1,000,000,000,000.00');
  });

  it('formatRatioPercent 返回纯数值（不含 %），1 位小数 ROUND_HALF_UP', () => {
    expect(formatRatioPercent({ numerator: 3, denominator: 40 })).toBe('7.5');
    expect(formatRatioPercent({ numerator: 7, denominator: 200 })).toBe('3.5');
    expect(formatRatioPercent({ numerator: 1, denominator: 20 })).toBe('5.0');
    expect(formatRatioPercent({ numerator: 1, denominator: 3 })).toBe('33.3');
    expect(formatRatioPercent({ numerator: 2, denominator: 3 })).toBe('66.7');
    expect(formatRatioPercent({ numerator: 1, denominator: 2000 })).toBe('0.1');
    expect(formatRatioPercent({ numerator: 0, denominator: 10 })).toBe('0.0');
    expect(formatRatioPercent({ numerator: 10, denominator: 10 })).toBe('100.0');
  });

  it('formatRatioPercent 不使用浮点除法边界错误（e.g. 1/8 → 12.5）', () => {
    expect(formatRatioPercent({ numerator: 1, denominator: 8 })).toBe('12.5');
    expect(formatRatioPercent({ numerator: 29, denominator: 200 })).toBe('14.5');
    expect(formatRatioPercent({ numerator: 1, denominator: 16 })).toBe('6.3');
  });

  it('formatRatioPercent 非法分母抛错，不产生 NaN/% 异常', () => {
    expect(() => formatRatioPercent({ numerator: 1, denominator: 0 })).toThrow();
    expect(() => formatRatioPercent({ numerator: 1, denominator: -5 })).toThrow();
  });

  it('formatPercentRatio 支持小数分子/分母（分组占比）', () => {
    expect(formatPercentRatio('300', '750')).toBe('40.0');
    expect(formatPercentRatio('1280500', '3940000')).toBe('32.5');
    expect(formatPercentRatio('-50', '100')).toBe('-50.0');
    expect(() => formatPercentRatio('1', '0')).toThrow();
    expect(() => formatPercentRatio('1', '-5')).toThrow();
  });

  it('formatMean 除法中间精度 DP=40', () => {
    expect(formatMean('750', 10)).toBe('75.00');
    expect(formatMean('350', 3)).toBe('116.67');
    expect(formatMean('1', 3)).toBe('0.33');
    expect(formatMean('-100', 4)).toBe('-25.00');
    expect(() => formatMean('1', 0)).toThrow();
  });

  it('formatCount 为整数、无千分位', () => {
    expect(formatCount(1000)).toBe('1000');
    expect(formatCount(0)).toBe('0');
    expect(formatCount(50)).toBe('50');
    expect(() => formatCount(1.5)).toThrow();
  });
});
