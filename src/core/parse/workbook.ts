import * as XLSX from 'xlsx';
import { AppError } from '../errors';
import type { LoadedWorkbook, ParsedWorkbook } from '../types';
import { guardWorkbook, type GuardLimits } from './guard';
import { extractSheet } from './sheet';

/**
 * 解析前护栏 → SheetJS 读取。`loadWorkbook` 是统一入口，保证 guard 先于 XLSX.read。
 * 读取选项：dense、只读缓存值（不计算公式）、保留数字格式（用于日期识别）。
 */
export function readWorkbookUnsafe(bytes: Uint8Array): XLSX.WorkBook {
  try {
    return XLSX.read(bytes, {
      type: 'array',
      dense: true,
      cellDates: false,
      cellNF: true,
      cellText: false,
      raw: true,
    } as XLSX.ParsingOptions);
  } catch (err) {
    if (err instanceof AppError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    if (/password|encrypt/i.test(message)) {
      throw new AppError('ENCRYPTED_FILE', message);
    }
    throw new AppError('CORRUPT_FILE', message);
  }
}

/** 读取已通过护栏校验的工作簿并包装为可释放的 Sheet 访问器 */
export function openWorkbook(u8: Uint8Array): LoadedWorkbook {
  const wb = readWorkbookUnsafe(u8);
  const sheetNames = Array.isArray(wb.SheetNames) ? [...wb.SheetNames] : [];
  if (sheetNames.length === 0) {
    throw new AppError('EMPTY_WORKBOOK');
  }
  return {
    sheetNames,
    getSheet(name: string): unknown {
      return wb.Sheets[name];
    },
    releaseSheet(name: string): void {
      // 释放已完成 Sheet 的引用，降低多 Sheet 工作簿的峰值内存
      delete wb.Sheets[name];
      const idx = wb.SheetNames.indexOf(name);
      if (idx >= 0) wb.SheetNames.splice(idx, 1);
    },
  };
}

/**
 * 解析前护栏 + 工作簿读取 + 空工作簿检查（不含解析后单元格兜底）。
 * limits 可选，供测试注入较小阈值；默认使用 guard.ts 的集中常量。
 */
export function loadWorkbook(bytes: ArrayBuffer | Uint8Array, limits?: GuardLimits): LoadedWorkbook {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  guardWorkbook(u8, limits);
  return openWorkbook(u8);
}

/** 便捷入口（单测/离线分析用）：读取并提取全部 Sheet 的原始行列结构 */
export function parseWorkbook(
  bytes: ArrayBuffer | Uint8Array,
  options: { headerRow: number },
  fileName = '',
): ParsedWorkbook {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const loaded = loadWorkbook(u8);
  const sheets = loaded.sheetNames.map((name, i) => {
    const ws = loaded.getSheet(name);
    const raw = extractSheet(ws, { sheetIndex: i, name, headerRow: options.headerRow });
    loaded.releaseSheet(name);
    return raw;
  });
  return { fileName, fileSize: u8.byteLength, sheets };
}
