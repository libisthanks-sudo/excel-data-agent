import Big from 'big.js';
import type { Ratio } from '../types';

/**
 * 十进制运算与展示格式化（AC13；ADR-003）。
 * - 全局 ROUND_HALF_UP（Big.RM = 1），中间计算 DP=40 不提前舍入；
 * - 统计值以规范十进制字符串传递；
 * - 比例只接收整数比 Ratio；
 * - P2-1（方案 B）：formatRatioPercent / formatPercentRatio 返回**纯数值字符串**（如 "7.5"），
 *   模板自行拼接 `%`，避免与模板的 `%` 重复。
 */
export const BigDP = 40;
Big.DP = BigDP;
Big.RM = Big.roundHalfUp;

const ZERO = new Big(0);

function stripLeadingZeroInt(intPart: string): string {
  // 保留单个 0；不改变 Big 输出本身
  return intPart;
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 去重并规范化 -0 输出 */
function normalizeFormatted(text: string): string {
  return text === '-0.00' || text === '-0.0' ? text.slice(1) : text;
}

/** 将任意有限十进制输入转为纯数值字符串（可带符号、小数），用于百分比格式 */
export function toPureDecimalString(value: Big): string {
  return value.toString();
}

/**
 * 金额/统计值格式化：2 位小数 + 千分位，ROUND_HALF_UP。
 * 例：1,280,500.00 / -1,234.50；1.005 → 1.01，-1.005 → -1.01。
 */
export function formatNumber(value: string | number | Big): string {
  const b = value instanceof Big ? value : new Big(value);
  if (!b.eq(b)) throw new Error('formatNumber received NaN');
  // Big.toFixed(2) 使用全局 RM = roundHalfUp，按绝对值进位（1.005→1.01，-1.005→-1.01）
  const fixed = b.toFixed(2);
  const negative = fixed.startsWith('-');
  const digits = negative ? fixed.slice(1) : fixed;
  const [intPart, fracPart] = digits.split('.');
  const grouped = `${stripLeadingZeroInt(intPart)}.${fracPart ?? '00'}`;
  const withCommas = grouped.replace(/^(\d+)/, (m) => groupThousands(m));
  const result = `${negative ? '-' : ''}${withCommas}`;
  return normalizeFormatted(result);
}

/**
 * 整数比 Ratio 转百分比数值部分（1 位小数，ROUND_HALF_UP，**不含 `%`**）。
 * 例：3/40 → "7.5"；7/200 → "3.5"；1/20 → "5.0"；1/3 → "33.3"。
 */
export function formatRatioPercent(ratio: Ratio): string {
  const { numerator, denominator } = ratio;
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    throw new Error(`Invalid ratio: ${numerator}/${denominator}`);
  }
  const b = new Big(numerator).times(100).div(denominator);
  // 在 DP=40 除法结果上按 RM（ROUND_HALF_UP）保留 1 位
  const fixed = b.toFixed(1);
  return normalizeFormatted(fixed);
}

/**
 * 由两个十进制数值计算百分比数值部分（不含 `%`，1 位小数，ROUND_HALF_UP）。
 * 用于洞察分组占比（分子/分母均为 M 的合计值，可能为小数）。
 */
export function formatPercentRatio(numerator: string | number | Big, denominator: string | number | Big): string {
  const n = numerator instanceof Big ? numerator : new Big(numerator);
  const d = denominator instanceof Big ? denominator : new Big(denominator);
  if (d.lte(ZERO)) {
    throw new Error('formatPercentRatio requires positive denominator');
  }
  const b = n.times(100).div(d);
  return normalizeFormatted(b.toFixed(1));
}

/** 计数格式化：整数、无小数位、无千分位（按 PRD 示例 `1000`） */
export function formatCount(n: number): string {
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw new Error(`formatCount requires integer, got ${n}`);
  }
  return String(n === 0 ? 0 : n);
}

/** 统计均值：合计 ÷ 参与行数，DP=40 计算后按 formatNumber 规则展示 */
export function formatMean(sum: string | number | Big, participatingRows: number): string {
  if (!Number.isFinite(participatingRows) || participatingRows <= 0) {
    throw new Error('formatMean requires positive participatingRows');
  }
  const s = sum instanceof Big ? sum : new Big(sum);
  const mean = s.div(participatingRows);
  return formatNumber(mean);
}

/** 金额展示用的小数位（供测试/诊断） */
export function roundTo2(value: Big): string {
  return formatNumber(value);
}
