import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as XLSX from 'xlsx';
import { analyzeRawSheet, analyzeWorkbook } from '../../src/core/analyze/analyzeWorkbook';
import { extractSheet } from '../../src/core/parse/sheet';
import { parseWorkbook } from '../../src/core/parse/workbook';
import type { SheetAnalysis } from '../../src/core/types';

export const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');

export function loadFixture(name: string): ArrayBuffer {
  const buf = fs.readFileSync(path.join(fixturesDir, name));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

export function analyzeFixture(name: string, headerRow = 1): SheetAnalysis[] {
  const parsed = parseWorkbook(loadFixture(name), { headerRow }, name);
  return analyzeWorkbook(parsed, { headerRow }).sheets;
}

/** 用内存中的二维数组（SheetJS aoa_to_sheet）构造单 Sheet 并分析 */
export function analyzeAoa(
  rows: unknown[][],
  headerRow = 1,
  sheetName = 'Sheet1',
  mutate?: (ws: XLSX.WorkSheet) => void,
): SheetAnalysis {
  const ws = XLSX.utils.aoa_to_sheet(rows as XLSX.CellObject[][]);
  if (mutate) mutate(ws);
  const raw = extractSheet(ws, { sheetIndex: 0, name: sheetName, headerRow });
  return analyzeRawSheet(raw);
}
