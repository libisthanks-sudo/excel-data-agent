import * as XLSX from 'xlsx';
import { CELL_DATE, CELL_EMPTY, CELL_NUM_NUMBER, CELL_NUM_STRING, CELL_TEXT } from '../types';

/**
 * 单元格分类（data-model.md §3.2）：空值 → 日期 → 数值 → 文本 排他分类。
 * 日期不输出具体日期值，仅用于类型推断（numeric/date/text 比例）。
 */

export interface ClassifiedCell {
  kind: 'empty' | 'numeric' | 'date' | 'text';
  /** empty 时为空字符串；numeric 时为规范十进制字符串；text 为 trim 后文本；date 为展示文本 */
  value: string;
  /** 来自 SheetJS 数值单元格时的原始有限 number */
  numberValue?: number;
}

const EMPTY_CELL: ClassifiedCell = { kind: 'empty', value: '' };

const DATE_PATTERNS: Array<{ re: RegExp; ymd: true }> = [
  { re: /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/, ymd: true },
  { re: /^(\d{4})\/(\d{1,2})\/(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/, ymd: true },
  { re: /^(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s*(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/, ymd: true },
];

function isValidCalendarDate(y: number, m: number, d: number, hh?: number, mm?: number, ss?: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  if (hh !== undefined && (hh < 0 || hh > 23)) return false;
  if (mm !== undefined && (mm < 0 || mm > 59)) return false;
  if (ss !== undefined && (ss < 0 || ss > 59)) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isDateString(text: string): boolean {
  for (const { re } of DATE_PATTERNS) {
    const m = re.exec(text);
    if (!m) continue;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const hh = m[4] !== undefined ? Number(m[4]) : undefined;
    const mi = m[5] !== undefined ? Number(m[5]) : undefined;
    const ss = m[6] !== undefined ? Number(m[6]) : undefined;
    if (isValidCalendarDate(y, mo, d, hh, mi, ss)) return true;
  }
  return false;
}

const NUMERIC_STRING_RE = /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;

/** 解析可接受数值文本为规范十进制字符串；不可解析返回 null */
export function parseNumericString(text: string): string | null {
  const trimmed = text.trim();
  if (!NUMERIC_STRING_RE.test(trimmed)) return null;
  const cleaned = trimmed.replace(/,/g, '');
  // P2-1：big.js 不接受前导 '+'，规范十进制字符串需去除可选前导 '+'（保留原精度与负号）
  return cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
}

function classifyString(raw: string): ClassifiedCell {
  const trimmed = raw.trim();
  if (trimmed === '') return EMPTY_CELL;
  if (isDateString(trimmed)) return { kind: 'date', value: trimmed };
  const num = parseNumericString(trimmed);
  if (num !== null) return { kind: 'numeric', value: num };
  return { kind: 'text', value: trimmed };
}

/** 判断原始单元格是否非空（快速路径） */
export function isNonEmptyCell(cell: unknown): boolean {
  if (cell === null || cell === undefined) return false;
  if (typeof cell === 'string') return cell.trim() !== '';
  if (typeof cell === 'number') return !Number.isNaN(cell);
  if (typeof cell === 'boolean') return true;
  if (cell instanceof Date) return true;
  if (typeof cell === 'object') {
    const c = cell as Record<string, unknown>;
    if (c.t === 'z') return false;
    if (c.v === null || c.v === undefined) return false;
    if (typeof c.v === 'string') return c.v.trim() !== '';
    return true;
  }
  return false;
}

/** 将 SheetJS 单元格对象/原始值分类 */
export function classifyCell(cell: unknown): ClassifiedCell {
  if (cell === null || cell === undefined) return EMPTY_CELL;
  if (typeof cell === 'string') return classifyString(cell);
  if (typeof cell === 'number') {
    if (!Number.isFinite(cell)) return { kind: 'text', value: String(cell) };
    return { kind: 'numeric', value: String(cell), numberValue: cell };
  }
  if (typeof cell === 'boolean') return { kind: 'text', value: cell ? 'TRUE' : 'FALSE' };
  if (cell instanceof Date) return { kind: 'date', value: cell.toISOString() };
  if (typeof cell !== 'object') return EMPTY_CELL;

  const c = cell as { t?: string; v?: unknown; w?: string; z?: string; f?: string };
  if (c.t === 'z') return EMPTY_CELL;
  if (c.v === null || c.v === undefined) {
    // 公式单元格无缓存结果视为空单元格；无类型/无值视为空
    return EMPTY_CELL;
  }
  if (c.t === 'n') {
    const v = typeof c.v === 'number' ? c.v : Number(c.v);
    if (!Number.isFinite(v)) return { kind: 'text', value: String(c.v) };
    // 日期数字格式：数值型且具备日期格式 → 日期（不计数值）
    if (typeof c.z === 'string' && c.z !== '' && XLSX.SSF.is_date(c.z)) {
      return { kind: 'date', value: String(v) };
    }
    return { kind: 'numeric', value: String(v), numberValue: v };
  }
  if (c.t === 's' || c.t === 'str') {
    return typeof c.v === 'string' ? classifyString(c.v) : classifyString(String(c.v));
  }
  if (c.t === 'b') {
    return { kind: 'text', value: c.v ? 'TRUE' : 'FALSE' };
  }
  if (c.t === 'e') {
    const text = typeof c.w === 'string' && c.w !== '' ? c.w : String(c.v);
    return { kind: 'text', value: text };
  }
  if (c.t === 'd') {
    if (c.v instanceof Date) return { kind: 'date', value: c.v.toISOString() };
    return classifyString(String(c.v));
  }
  if (typeof c.v === 'string') return classifyString(c.v);
  if (typeof c.v === 'number') return classifyCell(c.v);
  if (typeof c.v === 'boolean') return { kind: 'text', value: c.v ? 'TRUE' : 'FALSE' };
  return { kind: 'text', value: String(c.v).trim() };
}

/** 单元格展示文本（表头/示例用）：trim 后文本；数值以规范十进制展示 */
export function cellDisplayText(cell: unknown): string {
  const c = classifyCell(cell);
  if (c.kind === 'empty') return '';
  return c.value.trim();
}

/** 0-based 列号转 Excel 列字母（0→A，25→Z，26→AA） */
export function excelColumnLetter(colIndex: number): string {
  let n = colIndex + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** 将 classifyCell 结果映射到紧凑列存储编码 */
export function kindToCode(c: ClassifiedCell): number {
  if (c.kind === 'empty') return CELL_EMPTY;
  if (c.kind === 'numeric') return c.numberValue !== undefined ? CELL_NUM_NUMBER : CELL_NUM_STRING;
  if (c.kind === 'date') return CELL_DATE;
  return CELL_TEXT;
}
