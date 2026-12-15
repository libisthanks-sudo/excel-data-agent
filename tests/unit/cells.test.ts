import { describe, expect, it } from 'vitest';
import {
  cellDisplayText,
  classifyCell,
  excelColumnLetter,
  isDateString,
  isNonEmptyCell,
  parseNumericString,
} from '../../src/core/parse/cells';

describe('cells：空值/数值/日期/文本分类（data-model.md §3.2）', () => {
  it('空值判定：null/undefined/empty/空白；N/A、—、- 不是空值是文本', () => {
    expect(classifyCell(null).kind).toBe('empty');
    expect(classifyCell(undefined).kind).toBe('empty');
    expect(classifyCell('').kind).toBe('empty');
    expect(classifyCell('   ').kind).toBe('empty');
    expect(classifyCell({ t: 's', v: '  ' }).kind).toBe('empty');
    expect(classifyCell({ t: 'z' }).kind).toBe('empty');
    expect(classifyCell({ t: 'n', f: 'A1+B1' }).kind).toBe('empty'); // 公式无缓存结果视为空
    for (const text of ['N/A', '—', '-', 'abc']) {
      const c = classifyCell(text);
      expect(c.kind).toBe('text');
      expect(c.value).toBe(text);
      expect(isNonEmptyCell(text)).toBe(true);
      expect(isNonEmptyCell({ t: 's', v: text })).toBe(true);
    }
  });

  it('数值解析：整数、小数、负数、千分位、前后空白；拒绝货币/百分号/括号负数/非数值', () => {
    expect(parseNumericString(' 1,234.50 ')).toBe('1234.50');
    expect(parseNumericString('-12.5')).toBe('-12.5');
    // P2-1：前导 '+' 必须去除，输出规范十进制字符串（big.js 不接受 '+3'）
    expect(parseNumericString('+3')).toBe('3');
    expect(parseNumericString('+1,234.50')).toBe('1234.50');
    expect(parseNumericString('+0.5')).toBe('0.5');
    expect(parseNumericString(' +7 ')).toBe('7');
    expect(parseNumericString('12,345,678')).toBe('12345678');
    expect(parseNumericString('0')).toBe('0');
    for (const bad of ['$100', '100%', '(123)', 'N/A', '—', '-', '1,23', 'abc', '1e5']) {
      expect(parseNumericString(bad)).toBeNull();
    }
    const c = classifyCell({ t: 'n', v: 42 });
    expect(c).toEqual({ kind: 'numeric', value: '42', numberValue: 42 });
    const s = classifyCell({ t: 's', v: ' 1,000 ' });
    expect(s.kind).toBe('numeric');
    expect(s.value).toBe('1000');
    expect(classifyCell('+5')).toEqual({ kind: 'numeric', value: '5' });
    expect(classifyCell({ t: 's', v: '+1,234.50' })).toEqual({ kind: 'numeric', value: '1234.50' });
    expect(classifyCell('  xyz  ').value).toBe('xyz');
  });

  it('数值单元格 NaN/Infinity 不参与数值分类', () => {
    const nan = classifyCell({ t: 'n', v: Number.NaN });
    expect(nan.kind).not.toBe('numeric');
    const inf = classifyCell(Infinity);
    expect(inf.kind).not.toBe('numeric');
  });

  it('日期解析：明确格式字符串为日期；歧义格式视为文本；日期单元格不计数值', () => {
    for (const ok of [
      '2024-01-05',
      '2024/1/5',
      '2024年1月5日',
      '2024-01-05 10:30',
      '2024-01-05T10:30:45',
      '2024年1月5日 8:05',
    ]) {
      expect(isDateString(ok)).toBe(true);
      expect(classifyCell(ok).kind).toBe('date');
    }
    for (const bad of ['01/02/2024', '2024-02-30', '2024-13-01', '2024-01-05 25:00', '2024-1-5x']) {
      expect(isDateString(bad)).toBe(false);
    }
    expect(classifyCell('01/02/2024').kind).toBe('text');
    // Excel 日期格式数值单元格 → 日期（不解析为数值）
    const dateCell = classifyCell({ t: 'n', v: 45296, z: 'yyyy-mm-dd' });
    expect(dateCell.kind).toBe('date');
    // 无日期格式的数值 → 数值
    expect(classifyCell({ t: 'n', v: 45296, z: 'General' }).kind).toBe('numeric');
  });

  it('布尔/错误值按文本处理；cellDisplayText 用于表头', () => {
    expect(classifyCell({ t: 'b', v: true })).toEqual({ kind: 'text', value: 'TRUE' });
    expect(classifyCell({ t: 'b', v: false })).toEqual({ kind: 'text', value: 'FALSE' });
    expect(classifyCell({ t: 'e', v: 42, w: '#N/A' })).toEqual({ kind: 'text', value: '#N/A' });
    expect(cellDisplayText({ t: 's', v: ' 销售额 ' })).toBe('销售额');
    expect(cellDisplayText({ t: 'n', v: 2024 })).toBe('2024');
    expect(cellDisplayText(undefined)).toBe('');
  });

  it('excelColumnLetter：0→A，25→Z，26→AA，27→AB（列号 28 = AB）', () => {
    expect(excelColumnLetter(0)).toBe('A');
    expect(excelColumnLetter(25)).toBe('Z');
    expect(excelColumnLetter(26)).toBe('AA');
    expect(excelColumnLetter(27)).toBe('AB');
    expect(excelColumnLetter(701)).toBe('ZZ');
    expect(excelColumnLetter(702)).toBe('AAA');
  });
});
