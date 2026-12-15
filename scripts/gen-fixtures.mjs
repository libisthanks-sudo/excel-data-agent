#!/usr/bin/env node
/**
 * 夹具生成器（test-strategy.md §2）：
 * - 默认生成小体积 AC 夹具与手算黄金 Fixture 到 tests/fixtures/，并写入独立计算的 expected.json；
 * - `--perf <dir>` 生成真实行列规模性能夹具（5/18/20 MB 与长文本形态）到指定目录（不提交仓库），
 *   并输出 metadata.json（rows/cols/totalCells/fileBytes/decompressedBytes/sheetCount/form）。
 *
 * 期望值计算（independentlyAnalyze）完全独立于 src/ 实现，作为交叉校验的第二来源；
 * G1–G3 手算黄金期望硬编码在单测中（golden-cases.md），不依赖本脚本。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';
import * as XLSX from 'xlsx';
import Big from 'big.js';

Big.DP = 40;
Big.RM = Big.roundHalfUp;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixturesDir = path.join(repoRoot, 'tests', 'fixtures');

/* ---------------------------- 通用格式化（独立实现） ---------------------------- */

function fmtNumber(v) {
  const b = v instanceof Big ? v : new Big(v);
  const fixed = b.toFixed(2);
  const neg = fixed.startsWith('-');
  const digits = neg ? fixed.slice(1) : fixed;
  const [intPart, frac] = digits.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const out = `${neg ? '-' : ''}${grouped}.${frac ?? '00'}`;
  return out === '-0.00' ? '0.00' : out;
}
function fmtPercentRatio(num, den) {
  const b = new Big(num).times(100).div(den);
  const fixed = b.toFixed(1);
  return fixed === '-0.0' ? '0.0' : fixed;
}
function fmtRatio(r) {
  return fmtPercentRatio(r.numerator, r.denominator);
}

/* ------------------------------- 独立期望计算 ------------------------------- */

const DATE_RE = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$/;
const NUM_RE = /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;

function isCellEmpty(v) {
  if (v === null || v === undefined) return true;
  if (typeof v === 'string') return v.trim() === '';
  return false;
}
function classifyRaw(v) {
  if (isCellEmpty(v)) return { kind: 'empty' };
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return { kind: 'text', value: String(v) };
    return { kind: 'numeric', value: String(v) };
  }
  if (typeof v === 'boolean') return { kind: 'text', value: v ? 'TRUE' : 'FALSE' };
  const s = String(v).trim();
  if (DATE_RE.test(s)) return { kind: 'date', value: s };
  if (NUM_RE.test(s)) return { kind: 'numeric', value: s.replace(/,/g, '').replace(/^\+/, '') };
  return { kind: 'text', value: s };
}

function independentlyAnalyze(sheetName, aoa, headerRow = 1) {
  const header = aoa[headerRow - 1] ?? [];
  const dataRows = aoa.slice(headerRow).filter((r) => r && r.some((c) => !isCellEmpty(c)));
  if (dataRows.length === 0) {
    return { sheetName, status: 'no_data', dataRowCount: 0, columns: [], insights: [], insightStatus: 'no_data' };
  }
  let maxCol = 0;
  const consider = (r) => {
    for (let c = 0; c < (r?.length ?? 0); c += 1) if (!isCellEmpty(r[c])) maxCol = Math.max(maxCol, c);
  };
  consider(header);
  dataRows.forEach(consider);

  const columns = [];
  let skippedUnnamedEmptyCols = 0;
  for (let c = 0; c <= maxCol; c += 1) {
    const h = header[c];
    const headerText = isCellEmpty(h) ? '' : String(h).trim();
    const cells = dataRows.map((r) => classifyRaw(r[c]));
    const nonEmpty = cells.filter((x) => x.kind !== 'empty').length;
    if (headerText === '' && nonEmpty === 0) {
      skippedUnnamedEmptyCols += 1;
      continue;
    }
    const letter = colLetter(c);
    const name = headerText === '' ? `列${letter}` : headerText;
    columns.push({ index: columns.length, excelLetter: letter, name, cells, nonEmpty });
  }
  const dataRowCount = dataRows.length;
  const built = columns.map((col) => {
    const counts = { numeric: 0, date: 0, text: 0 };
    for (const x of col.cells) {
      if (x.kind === 'numeric') counts.numeric += 1;
      else if (x.kind === 'date') counts.date += 1;
      else if (x.kind === 'text') counts.text += 1;
    }
    let type = 'text';
    if (col.nonEmpty === 0) type = 'empty';
    else if (counts.numeric * 5 >= col.nonEmpty * 4) type = 'numeric';
    else if (counts.date * 5 >= col.nonEmpty * 4) type = 'date';
    let numeric = null;
    let topValues = null;
    let uniqueCount = 0;
    if (type === 'numeric') {
      let sum = new Big(0);
      let min = null;
      let max = null;
      let participating = 0;
      const examples = [];
      const seenEx = new Set();
      col.cells.forEach((x, i) => {
        if (x.kind === 'numeric') {
          const b = new Big(x.value);
          sum = sum.plus(b);
          if (min === null || b.lt(min)) min = b;
          if (max === null || b.gt(max)) max = b;
          participating += 1;
        } else if (x.kind === 'text' || x.kind === 'date') {
          if (examples.length < 3 && !seenEx.has(x.value)) {
            seenEx.add(x.value);
            examples.push(x.value);
          }
        }
        void i;
      });
      numeric = {
        sum: sum.toString(),
        mean: sum.div(participating).toString(),
        min: min.toString(),
        max: max.toString(),
        participatingRows: participating,
        nonNumericCount: col.nonEmpty - participating,
        nonNumericExamples: examples,
      };
    } else if (type === 'text') {
      const map = new Map();
      col.cells.forEach((x, i) => {
        if (x.kind === 'empty') return;
        const val = x.value;
        if (map.has(val)) map.get(val).count += 1;
        else map.set(val, { count: 1, first: i });
      });
      uniqueCount = map.size;
      const arr = [...map.entries()].map(([value, e]) => ({ value, ...e }));
      arr.sort((a, b) => b.count - a.count || a.first - b.first);
      topValues = arr.slice(0, 3).map((e) => ({
        value: e.value,
        count: e.count,
        ratio: { numerator: e.count, denominator: col.nonEmpty },
      }));
    }
    return {
      index: col.index,
      excelLetter: col.excelLetter,
      name: col.name,
      displayName: col.name,
      type,
      isNamedEmpty: col.nonEmpty === 0,
      nonEmptyCount: col.nonEmpty,
      missingCount: dataRowCount - col.nonEmpty,
      missingRate: { numerator: dataRowCount - col.nonEmpty, denominator: dataRowCount },
      numeric,
      topValues,
      uniqueCount,
      rawCells: col.cells,
    };
  });

  // 重复列名消歧
  const nameCount = new Map();
  built.forEach((c) => nameCount.set(c.name, (nameCount.get(c.name) ?? 0) + 1));
  built.forEach((c) => {
    c.displayName = (nameCount.get(c.name) ?? 0) >= 2 ? `${c.name}（${c.excelLetter}列）` : c.name;
  });

  // 指标列
  const excludedMetric = (name) => {
    const n = name.trim();
    if (['率', '占比', '百分比', '比例', '单价', '价格', '均价', '成本', '费用', '日期', '时间', '编号', '序号'].some((k) => n.includes(k))) return true;
    if (/(?:^|[^a-z])id(?:[^a-z]|$)/i.test(n)) return true;
    const compact = n.replace(/\s+/g, '').toLowerCase();
    if (['年', '月', '日', '年份', '月份', '日期', '时间', '编号', '序号', 'id'].includes(compact)) return true;
    if (/^\d{4}年?$/.test(compact)) return true;
    return false;
  };
  let metric = null;
  const numCols = built.filter((c) => c.type === 'numeric' && !excludedMetric(c.name));
  const groups = [
    ['销售额', '金额', '收入', '营收'],
    ['利润', '毛利'],
    ['销量', '数量'],
  ];
  for (let gi = 0; gi < groups.length && !metric; gi += 1) {
    const hit = numCols.find((c) => groups[gi].some((k) => c.name.includes(k)));
    if (hit) metric = hit;
  }
  if (!metric && numCols.length) {
    metric = [...numCols].sort((a, b) => b.nonEmptyCount - a.nonEmptyCount || a.index - b.index)[0];
  }
  if (metric && metric.numeric.participatingRows === 0) metric = null;

  // 维度列
  const excludedDim = (name) => {
    const n = name.trim();
    const low = n.toLowerCase();
    return ['日期', '时间', '编号', 'id', '序号', '年', '月', '日'].some((k) => (k === 'id' ? low.includes('id') : n.includes(k)));
  };
  const dimCandidates = built.filter(
    (c) => c.type === 'text' && c.nonEmptyCount >= 1 && c.uniqueCount >= 2 && c.uniqueCount <= 50 && c.uniqueCount !== c.nonEmptyCount && !excludedDim(c.name),
  );
  const dimGroups = [
    ['区域', '地区', '省份', '城市'],
    ['品类', '类别', '产品', '系列'],
    ['门店', '店铺', '渠道', '部门', '客户', '负责人', '行业'],
  ];
  const orderedDims = [];
  const used = new Set();
  for (const g of dimGroups) {
    for (const c of dimCandidates) {
      if (!used.has(c.index) && g.some((k) => c.name.includes(k))) {
        used.add(c.index);
        orderedDims.push(c);
      }
    }
  }
  for (const c of dimCandidates) if (!used.has(c.index)) orderedDims.push(c);
  const d1 = orderedDims[0] ?? null;
  const d2 = orderedDims[1] ?? null;

  const warnings = [];
  if (columns.some((c) => c.name.startsWith('列'))) warnings.push('PLACEHOLDER_COLUMN');
  // 表头异常（仅用于 expected 参考）
  const nonEmptyRowCount = (row) => (row ?? []).filter((c) => !isCellEmpty(c)).length;
  const hRow = header;
  const nextRow = aoa[headerRow] ?? [];
  const hNonEmpty = nonEmptyRowCount(hRow);
  const hNumeric = (hRow ?? []).filter((c) => classifyRaw(c).kind === 'numeric').length;
  const nextNonEmpty = nonEmptyRowCount(nextRow);
  if (hNonEmpty === 1 || (hNonEmpty > 0 && hNumeric * 2 >= hNonEmpty) || (nextNonEmpty > 0 && hNonEmpty * 2 <= nextNonEmpty)) {
    warnings.push('HEADER_ANOMALY');
  }
  for (const c of built) {
    if (c.isNamedEmpty) warnings.push('EMPTY_COLUMN');
    else {
      if (c.missingCount * 10 > dataRowCount * 3) warnings.push('MISSING_RATE_HIGH');
      if (c.type === 'numeric' && c.numeric.nonNumericCount > 0) warnings.push('MIXED_NON_NUMERIC');
    }
  }

  // 洞察
  const insights = [];
  if (!metric) {
    if (d1) {
      const top = d1.topValues[0];
      const p = fmtPercentRatio(top.count, dataRowCount);
      insights.push({
        kind: 'category_distribution',
        text: `[${sheetName}] ${d1.displayName}：出现次数最多的是「${top.value}」（${top.count} 行，占 ${p}%）—— 类别分布`,
      });
    }
  } else {
    const totalM = new Big(metric.numeric.sum);
    const bestGroup = (dim) => {
      const groupsMap = new Map();
      let emptySum = new Big(0);
      dataRows.forEach((row, ri) => {
        const dCell = dim.rawCells[ri];
        const mCell = metric.rawCells[ri];
        const mVal = mCell.kind === 'numeric' ? mCell.value : null;
        if (dCell.kind === 'empty') {
          if (mVal !== null) emptySum = emptySum.plus(mVal);
          return;
        }
        const key = dCell.value;
        if (!groupsMap.has(key)) groupsMap.set(key, { sum: new Big(0), valid: 0, first: ri });
        if (mVal !== null) {
          const g = groupsMap.get(key);
          g.sum = g.sum.plus(mVal);
          g.valid += 1;
        }
      });
      let best = null;
      for (const [key, g] of groupsMap) {
        if (g.valid === 0) continue;
        if (!best || g.sum.gt(best.sum)) best = { key, ...g };
      }
      return best ? { ...best, emptySum } : null;
    };
    const groupText = (dim, best) => {
      const prefix = `[${sheetName}] ${dim.displayName}：按${metric.displayName}合计最高的是「${best.key}」，${metric.displayName}合计 ${fmtNumber(best.sum)}，`;
      if (totalM.gt(0)) {
        const pct = fmtPercentRatio(best.sum, totalM);
        return `${prefix}占全部${metric.displayName}合计的 ${pct}% —— ${dim.displayName}分组对比`;
      }
      return `${prefix}占全部${metric.displayName}合计的 — —— ${dim.displayName}分组对比`;
    };
    if (d1) {
      const best = bestGroup(d1);
      if (best) insights.push({ kind: 'best_group', text: groupText(d1, best) });
    }
    insights.push({
      kind: 'overall_scale',
      text: `[${sheetName}] ${metric.displayName}：整体合计 ${fmtNumber(metric.numeric.sum)}，均值 ${fmtNumber(new Big(metric.numeric.sum).div(metric.numeric.participatingRows))}，参与统计 ${metric.numeric.participatingRows} 行 —— 整体规模`,
    });
    let third = null;
    const missingCandidates = built
      .filter((c) => c.nonEmptyCount >= 1 && !c.isNamedEmpty && c.missingCount * 20 >= dataRowCount)
      .sort((a, b) => b.missingCount - a.missingCount || a.index - b.index);
    if (missingCandidates.length) {
      const mc = missingCandidates[0];
      const k = mc.missingCount;
      third = {
        kind: 'missing_quality',
        text: `[${sheetName}] ${mc.displayName}：缺失 ${k} 行，占 ${fmtRatio({ numerator: k, denominator: dataRowCount })}%（总 ${dataRowCount} 行）—— 数据完整性需关注`,
      };
    }
    if (!third) {
      const mixedCandidates = built
        .filter((c) => c.type === 'numeric' && c.numeric.nonNumericCount >= 5 && c.numeric.participatingRows > 0)
        .sort((a, b) => b.numeric.nonNumericCount - a.numeric.nonNumericCount || a.index - b.index);
      if (mixedCandidates.length) {
        const mc = mixedCandidates[0];
        third = {
          kind: 'non_numeric_quality',
          text: `[${sheetName}] ${mc.displayName}：含 ${mc.numeric.nonNumericCount} 个非数值内容（如 ${mc.numeric.nonNumericExamples.slice(0, 3).join('、')}），未计入统计 —— 数据格式需关注`,
        };
      }
    }
    if (!third && d2) {
      const best = bestGroup(d2);
      if (best) third = { kind: 'secondary_group', text: groupText(d2, best) };
    }
    if (third) insights.push(third);
  }

  return {
    sheetName,
    status: 'has_data',
    headerRow,
    dataRowCount,
    skippedUnnamedEmptyCols,
    columns: built.map((c) => ({
      index: c.index,
      name: c.name,
      displayName: c.displayName,
      type: c.type,
      isNamedEmpty: c.isNamedEmpty,
      nonEmptyCount: c.nonEmptyCount,
      missingCount: c.missingCount,
      missingRate: c.missingRate,
      numeric: c.numeric
        ? {
            sum: c.numeric.sum,
            mean: c.numeric.mean,
            min: c.numeric.min,
            max: c.numeric.max,
            participatingRows: c.numeric.participatingRows,
            nonNumericCount: c.numeric.nonNumericCount,
            nonNumericExamples: c.numeric.nonNumericExamples,
          }
        : null,
      topValues: c.topValues,
    })),
    metric: metric
      ? { columnName: metric.name, displayName: metric.displayName, reason: groups.some((g) => g.some((k) => metric.name.includes(k))) ? 'keyword' : 'fallback' }
      : null,
    dimensions: {
      d1: d1 ? d1.displayName : null,
      d2: d2 ? d2.displayName : null,
    },
    warnings: [...new Set(warnings)],
    insights: insights.map((i) => i.text),
    insightKinds: insights.map((i) => i.kind),
  };
}

/* ------------------------------- 小文件 XLSX 构造 ------------------------------- */

function colLetter(colIndex) {
  let n = colIndex + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function xmlEscape(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>
<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
</styleSheet>`;

/** 特殊单元格标记：{ styleOnly: true } 生成仅带样式无值的空单元格；{ dateSerial: number } 生成日期格式数值单元格 */
function cellXml(ref, cell) {
  if (cell === null || cell === undefined) return null;
  if (typeof cell === 'object' && !(cell instanceof Date)) {
    if (cell.styleOnly) return `<c r="${ref}" s="1"/>`;
    if (cell.dateSerial !== undefined) return `<c r="${ref}" s="1"><v>${cell.dateSerial}</v></c>`;
    if (cell.value !== undefined) return cellXml(ref, cell.value);
    return null;
  }
  if (cell === '') return null;
  if (typeof cell === 'number') {
    if (!Number.isFinite(cell)) return null;
    return `<c r="${ref}"><v>${cell}</v></c>`;
  }
  if (typeof cell === 'boolean') return `<c r="${ref}" t="b"><v>${cell ? 1 : 0}</v></c>`;
  const s = String(cell);
  if (s.trim() === '') {
    if (s.length > 0) return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(s)}</t></is></c>`;
    return null;
  }
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(s)}</t></is></c>`;
}

function buildSheetXml(rows, opts = {}) {
  let maxCol = 0;
  rows.forEach((r) => {
    maxCol = Math.max(maxCol, r?.length ?? 0);
  });
  const maxRow = rows.length;
  const dimension = opts.dimension ?? (maxRow > 0 && maxCol > 0 ? `A1:${colLetter(maxCol - 1)}${maxRow}` : 'A1');
  const parts = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    `<dimension ref="${dimension}"/>`,
    '<sheetViews><sheetView workbookViewId="0"/></sheetViews>',
    '<sheetFormatPr defaultRowHeight="15"/>',
  ];
  if (opts.colsXml) parts.push(opts.colsXml);
  if (opts.merges && opts.merges.length > 0) {
    parts.push(`<mergeCells count="${opts.merges.length}">${opts.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>`);
  }
  parts.push('<sheetData>');
  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r] ?? [];
    const cells = [];
    for (let c = 0; c < row.length; c += 1) {
      const xml = cellXml(`${colLetter(c)}${r + 1}`, row[c]);
      if (xml) cells.push(xml);
    }
    if (cells.length > 0) parts.push(`<row r="${r + 1}">${cells.join('')}</row>`);
    else if (opts.keepEmptyRows) parts.push(`<row r="${r + 1}"/>`);
  }
  parts.push('</sheetData>');
  parts.push('</worksheet>');
  return parts.join('');
}

function buildXlsxBuffer(sheets) {
  const enc = new TextEncoder();
  const files = {};
  const sheetOverrides = sheets
    .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join('');
  files['[Content_Types].xml'] = enc.encode(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${sheetOverrides}
</Types>`,
  );
  files['_rels/.rels'] = enc.encode(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
  );
  const sheetEntries = sheets
    .map(
      (s, i) =>
        `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
    )
    .join('');
  files['xl/workbook.xml'] = enc.encode(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${sheetEntries}</sheets>
</workbook>`,
  );
  const rels = sheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
    )
    .join('');
  files['xl/_rels/workbook.xml.rels'] = enc.encode(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${rels}
<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
  );
  files['xl/styles.xml'] = enc.encode(STYLES_XML);
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = enc.encode(buildSheetXml(s.rows, s.opts ?? {}));
  });
  return Buffer.from(zipSync(files, { level: 6 }));
}

/** 构造最小 OLE CFB 加密容器（含 EncryptionInfo / EncryptedPackage 目录项） */
function buildEncryptedOle() {
  const sectorSize = 512;
  const header = new Uint8Array(512);
  const hv = new DataView(header.buffer);
  const magic = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  magic.forEach((b, i) => header.set([b], i));
  hv.setUint16(28, 0xfffe, true); // byte order
  hv.setUint16(30, 9, true); // sector shift 512
  hv.setUint16(32, 6, true); // mini sector shift
  hv.setUint32(44, 1, true); // num FAT sectors
  hv.setUint32(48, 1, true); // first directory sector
  hv.setUint32(56, 4096, true); // mini stream cutoff
  hv.setUint32(60, 0xfffffffe, true); // first mini FAT = END
  hv.setUint32(64, 0, true); // num mini FAT sectors
  hv.setUint32(68, 0xfffffffe, true); // first DIFAT = END
  hv.setUint32(72, 0, true);
  for (let i = 0; i < 109; i += 1) hv.setUint32(76 + i * 4, i === 0 ? 0 : 0xffffffff, true);

  const fatSector = new Uint8Array(sectorSize).fill(0xff);
  const fv = new DataView(fatSector.buffer);
  fv.setUint32(0, 0xfffffffd, true); // sector 0 = FAT
  fv.setUint32(4, 0xfffffffe, true); // sector 1 = directory END

  const dirSector = new Uint8Array(sectorSize);
  const writeDirEntry = (offset, name, type) => {
    const nameBytes = Buffer.from(`${name}\0`, 'utf16le');
    dirSector.set(nameBytes, offset);
    const dv = new DataView(dirSector.buffer);
    dv.setUint16(offset + 64, nameBytes.length, true);
    dirSector[offset + 66] = type;
    dv.setUint32(offset + 116, 0xfffffffe, true);
    dv.setUint32(offset + 120, 0, true);
  };
  writeDirEntry(0, 'Root Entry', 5);
  writeDirEntry(128, 'EncryptionInfo', 2);
  writeDirEntry(256, 'EncryptedPackage', 2);

  return Buffer.concat([Buffer.from(header), Buffer.from(fatSector), Buffer.from(dirSector)]);
}

/* ------------------------------- 夹具数据构造 ------------------------------- */

const REGIONS = ['华东', '华北', '华南', '西南'];
const CATEGORIES = ['数码', '家居', '服饰', '食品'];

function buildAc1Rows() {
  const header = ['日期', '区域', '门店', '品类', '销量', '销售额', '成本', '利润率', '负责人', '备注'];
  const rows = [header];
  for (let i = 0; i < 1000; i += 1) {
    const date = `2024-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`;
    const region = REGIONS[i % 4];
    const store = `门店${String((i % 20) + 1).padStart(2, '0')}`;
    const category = CATEGORIES[i % 4];
    const qty = 1 + ((i * 7) % 20);
    const amountCents = (100 + ((i * 37) % 900)) * 100 + (i % 4) * 25;
    const amount = amountCents / 100;
    const costCents = Math.floor(amountCents * 0.6);
    const cost = costCents / 100;
    const profitRate = (10 + (i % 30)) / 100;
    const owner = `负责人${(i % 10) + 1}`;
    const remark = `备注${i + 1}`;
    rows.push([date, region, store, category, qty, amount, cost, profitRate, owner, remark]);
  }
  return rows;
}

function cloneRows(rows) {
  return rows.map((r) => r.slice());
}

function buildFixtures() {
  fs.mkdirSync(fixturesDir, { recursive: true });
  const expected = {};
  const writeXlsx = (name, sheets) => {
    const buf = buildXlsxBuffer(sheets);
    fs.writeFileSync(path.join(fixturesDir, name), buf);
  };
  // G1/G2/G3 手算黄金夹具（期望硬编码在单测）
  const g1 = [
    ['区域', '销量', '销售额', '成本', '备注'],
    ['华东', 10, 100, 60, '备注1'],
    ['华东', 20, 100, 60, '备注2'],
    ['华东', 30, 100, 60, '备注3'],
    ['华北', 40, 100, 60, '备注4'],
    ['华北', 'N/A', 100, 60, '备注5'],
    ['华北', null, 100, 60, '备注6'],
    ['华南', null, 50, 30, '备注7'],
    ['华南', null, 50, 30, '备注8'],
    [null, null, 20, 12, '备注9'],
    [null, null, 30, 18, '备注10'],
  ];
  writeXlsx('golden-g1.xlsx', [{ name: '样例G1', rows: g1 }]);
  expected['golden-g1.xlsx'] = { sheets: [independentlyAnalyze('样例G1', g1)] };

  const g2 = [['区域', '销售额', '备注']];
  for (let i = 1; i <= 10; i += 1) g2.push(['华东', 10, `备注${i}`]);
  for (let i = 11; i <= 19; i += 1) g2.push(['华北', 10, `备注${i}`]);
  g2.push(['华北', 10, null]);
  writeXlsx('golden-g2.xlsx', [{ name: '样例G2', rows: g2 }]);
  expected['golden-g2.xlsx'] = { sheets: [independentlyAnalyze('样例G2', g2)] };

  const g3 = [
    ['区域', '销售额'],
    ['华东', 100],
    ['华东', 20],
    ['华北', -40],
    ['华南', -60],
    ['华北', -20],
  ];
  writeXlsx('golden-g3.xlsx', [{ name: '退货明细', rows: g3 }]);
  expected['golden-g3.xlsx'] = { sheets: [independentlyAnalyze('退货明细', g3)] };

  // AC1
  const ac1Rows = buildAc1Rows();
  writeXlsx('ac1-sales-1000.xlsx', [{ name: '销售明细', rows: ac1Rows }]);
  expected['ac1-sales-1000.xlsx'] = { sheets: [independentlyAnalyze('销售明细', ac1Rows)] };

  // AC3a / AC3b / AC4 / combined
  const ac3aRows = cloneRows(ac1Rows);
  for (let i = 1; i <= 50; i += 1) ac3aRows[i][9] = null;
  writeXlsx('ac3a-missing-5pct.xlsx', [{ name: '销售明细', rows: ac3aRows }]);
  expected['ac3a-missing-5pct.xlsx'] = { sheets: [independentlyAnalyze('销售明细', ac3aRows)] };

  const ac3bRows = cloneRows(ac1Rows);
  for (let i = 1; i <= 49; i += 1) ac3bRows[i][9] = null;
  writeXlsx('ac3b-missing-lt5pct.xlsx', [{ name: '销售明细', rows: ac3bRows }]);
  expected['ac3b-missing-lt5pct.xlsx'] = { sheets: [independentlyAnalyze('销售明细', ac3bRows)] };

  const ac4Rows = cloneRows(ac1Rows);
  for (let i = 1; i <= 10; i += 1) ac4Rows[i][5] = i <= 5 ? 'N/A' : '—';
  writeXlsx('ac4-nonnumeric-10.xlsx', [{ name: '销售明细', rows: ac4Rows }]);
  expected['ac4-nonnumeric-10.xlsx'] = { sheets: [independentlyAnalyze('销售明细', ac4Rows)] };

  const ac34Rows = cloneRows(ac4Rows);
  for (let i = 1; i <= 50; i += 1) ac34Rows[i][9] = null;
  writeXlsx('ac3-ac4-combined.xlsx', [{ name: '销售明细', rows: ac34Rows }]);
  expected['ac3-ac4-combined.xlsx'] = { sheets: [independentlyAnalyze('销售明细', ac34Rows)] };

  // AC5
  const ac5Title = [
    ['2024年区域销售报表'],
    ['区域', '销售额'],
    ['华东', 10],
    ['华北', 20],
    ['华南', 30],
    ['华东', 40],
  ];
  writeXlsx('ac5-title-row.xlsx', [{ name: 'Sheet1', rows: ac5Title }]);
  expected['ac5-title-row.xlsx'] = {
    sheets: [independentlyAnalyze('Sheet1', ac5Title, 1)],
    reparseHeaderRow2: independentlyAnalyze('Sheet1', ac5Title, 2),
  };

  const ac5Desc = [
    ['说明', '以下为2024年销售数据'],
    ['区域', '品类', '销售额', '备注'],
    ['华东', '数码', 100, '备注A'],
    ['华北', '家居', 200, '备注B'],
    ['华东', '服饰', 300, '备注C'],
    ['华南', '数码', 400, '备注D'],
  ];
  writeXlsx('ac5-description-row.xlsx', [{ name: 'Sheet1', rows: ac5Desc }]);
  expected['ac5-description-row.xlsx'] = {
    sheets: [independentlyAnalyze('Sheet1', ac5Desc, 1)],
    reparseHeaderRow2: independentlyAnalyze('Sheet1', ac5Desc, 2),
  };

  const ac5Numeric = [
    [2023, 2024, 0.5],
    ['区域', '销售额', '销量'],
    ['华东', 100, 4],
    ['华北', 200, 8],
  ];
  writeXlsx('ac5-numeric-header.xlsx', [{ name: 'Sheet1', rows: ac5Numeric }]);
  expected['ac5-numeric-header.xlsx'] = { sheets: [independentlyAnalyze('Sheet1', ac5Numeric, 1)] };

  // AC6 多 Sheet
  const ac6A = [
    ['区域', '销售额'],
    ['华东', 100],
    ['华北', 200],
    ['华东', 50],
  ];
  const ac6B = [
    ['区域', '销售额'],
    ['华南', 300],
    ['华东', 100],
    ['华南', 100],
  ];
  writeXlsx('ac6-multi-sheet.xlsx', [
    { name: '销售A', rows: ac6A },
    { name: '销售B', rows: ac6B },
  ]);
  expected['ac6-multi-sheet.xlsx'] = {
    sheets: [independentlyAnalyze('销售A', ac6A), independentlyAnalyze('销售B', ac6B)],
  };

  // AC7
  fs.writeFileSync(path.join(fixturesDir, 'ac7-not-excel.txt'), '这不是一个 Excel 文件。\n');
  fs.writeFileSync(path.join(fixturesDir, 'ac7-corrupt.xlsx'), Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('this is corrupted zip content')]));
  fs.writeFileSync(path.join(fixturesDir, 'ac7-empty.xlsx'), Buffer.alloc(0));
  fs.writeFileSync(path.join(fixturesDir, 'ac7-encrypted.xlsx'), buildEncryptedOle());

  // AC7/BIGDATA-4：结构完整但 worksheet deflate 压缩数据损坏的 xlsx（由 golden-g1 派生）
  {
    const good = fs.readFileSync(path.join(fixturesDir, 'golden-g1.xlsx'));
    const bad = Buffer.from(good);
    const view = new DataView(bad.buffer, bad.byteOffset, bad.byteLength);
    // 查找 EOCD → 中央目录 → xl/worksheets/sheet1.xml 的本地头数据起始位置
    let eocd = -1;
    for (let i = bad.length - 22; i >= Math.max(0, bad.length - 65557); i -= 1) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error('EOCD not found while generating ac7-corrupt-deflate.xlsx');
    const total = view.getUint16(eocd + 10, true);
    let pos = view.getUint32(eocd + 16, true);
    let dataStart = -1;
    for (let i = 0; i < total; i += 1) {
      const nameLen = view.getUint16(pos + 28, true);
      const extraLen = view.getUint16(pos + 30, true);
      const commentLen = view.getUint16(pos + 32, true);
      const name = bad.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
      if (name === 'xl/worksheets/sheet1.xml') {
        const localOff = view.getUint32(pos + 42, true);
        const localNameLen = view.getUint16(localOff + 26, true);
        const localExtraLen = view.getUint16(localOff + 28, true);
        dataStart = localOff + 30 + localNameLen + localExtraLen;
        break;
      }
      pos += 46 + nameLen + extraLen + commentLen;
    }
    if (dataStart < 0) throw new Error('sheet1.xml not found while generating ac7-corrupt-deflate.xlsx');
    bad[dataStart] = 0xff;
    bad[dataStart + 1] = 0xff;
    fs.writeFileSync(path.join(fixturesDir, 'ac7-corrupt-deflate.xlsx'), bad);
  }

  // AC8
  writeXlsx('ac8-empty-workbook.xlsx', []);
  writeXlsx('ac8-header-only.xlsx', [{ name: 'Sheet1', rows: [['区域', '销售额']] }]);
  writeXlsx('ac8-empty-sheet-multi.xlsx', [
    { name: '销售A', rows: ac6A },
    { name: '空白Sheet', rows: [] },
  ]);
  expected['ac8-header-only.xlsx'] = { sheets: [{ sheetName: 'Sheet1', status: 'no_data' }] };
  expected['ac8-empty-sheet-multi.xlsx'] = {
    sheets: [independentlyAnalyze('销售A', ac6A), { sheetName: '空白Sheet', status: 'no_data' }],
  };

  // AC16：A 区域 / B 品类 / C 无列名空列 / D 销售额 / E 备注（命名空列）/ F 仅格式空尾列
  const ac16Plain = [
    ['区域', '品类', null, '销售额', '备注'],
    ['华东', '数码', null, 100, null],
    ['华北', '家居', null, 200, null],
    ['华南', '数码', null, 300, null],
    ['华东', '家居', null, 400, null],
  ];
  const ac16Rows = [
    ['区域', '品类', null, '销售额', '备注', { styleOnly: true }],
    ['华东', '数码', null, 100, null, { styleOnly: true }],
    ['华北', '家居', null, 200, null, { styleOnly: true }],
    ['华南', '数码', null, 300, null, { styleOnly: true }],
    ['华东', '家居', null, 400, null, { styleOnly: true }],
  ];
  writeXlsx('ac16-empty-cols.xlsx', [
    {
      name: 'Sheet1',
      rows: ac16Rows,
      opts: {
        dimension: 'A1:F5',
        colsXml: '<cols><col min="1" max="5" width="12" customWidth="1"/><col min="6" max="6" width="12" customWidth="1"/></cols>',
      },
    },
  ]);
  expected['ac16-empty-cols.xlsx'] = {
    sheets: [
      {
        ...independentlyAnalyze('Sheet1', ac16Plain),
        dataRowCount: 4,
        columns: [
          { index: 0, name: '区域', displayName: '区域', type: 'text' },
          { index: 1, name: '品类', displayName: '品类', type: 'text' },
          { index: 2, name: '销售额', displayName: '销售额', type: 'numeric' },
          { index: 3, name: '备注', displayName: '备注', type: 'empty', isNamedEmpty: true },
        ],
        insights: [
          '[Sheet1] 区域：按销售额合计最高的是「华东」，销售额合计 500.00，占全部销售额合计的 50.0% —— 区域分组对比',
          '[Sheet1] 销售额：整体合计 1,000.00，均值 250.00，参与统计 4 行 —— 整体规模',
          '[Sheet1] 品类：按销售额合计最高的是「家居」，销售额合计 600.00，占全部销售额合计的 60.0% —— 品类分组对比',
        ],
        insightKinds: ['best_group', 'overall_scale', 'secondary_group'],
      },
    ],
  };

  // AC17：纯文本列 + 命名空列 + 某列缺失 10%
  const ac17Rows = [['区域', '品类', '备注', '空列']];
  for (let i = 0; i < 20; i += 1) {
    ac17Rows.push([i < 10 ? '华东' : '华北', i % 2 === 0 ? '数码' : '家居', i < 2 ? null : `文本${i}`, null]);
  }
  writeXlsx('ac17-text-only.xlsx', [{ name: 'Sheet1', rows: ac17Rows }]);
  expected['ac17-text-only.xlsx'] = { sheets: [independentlyAnalyze('Sheet1', ac17Rows)] };

  // AC18：1000 行，5 行区域为空、销售额有值
  const ac18Rows = [['区域', '销售额']];
  for (let i = 0; i < 995; i += 1) {
    ac18Rows.push([REGIONS[i % 4], 1000 + (i % 100) * 10]);
  }
  for (let i = 0; i < 5; i += 1) ac18Rows.push([null, 2000]);
  writeXlsx('ac18-empty-d1.xlsx', [{ name: '销售明细', rows: ac18Rows }]);
  expected['ac18-empty-d1.xlsx'] = { sheets: [independentlyAnalyze('销售明细', ac18Rows)] };

  // AC19
  const ac19Cost = [
    ['区域', '成本'],
    ['华东', 60],
    ['华东', 70],
    ['华北', 80],
    ['华南', 90],
    ['华北', 100],
  ];
  writeXlsx('ac19-region-cost.xlsx', [{ name: 'Sheet1', rows: ac19Cost }]);
  expected['ac19-region-cost.xlsx'] = { sheets: [independentlyAnalyze('Sheet1', ac19Cost)] };
  const ac19Ratio = [
    ['区域', '利润率'],
    ['华东', 0.2],
    ['华东', 0.3],
    ['华北', 0.4],
    ['华南', 0.15],
    ['华北', 0.25],
  ];
  writeXlsx('ac19-region-ratio.xlsx', [{ name: 'Sheet1', rows: ac19Ratio }]);
  expected['ac19-region-ratio.xlsx'] = { sheets: [independentlyAnalyze('Sheet1', ac19Ratio)] };
  const ac19Price = [
    ['区域', '单价'],
    ['华东', 10],
    ['华东', 12],
    ['华北', 20],
    ['华南', 30],
    ['华北', 25],
  ];
  writeXlsx('ac19-region-price.xlsx', [{ name: 'Sheet1', rows: ac19Price }]);
  expected['ac19-region-price.xlsx'] = { sheets: [independentlyAnalyze('Sheet1', ac19Price)] };
  const ac19Only = [['利润率'], [0.2], [0.3], [-0.1], [0.05]];
  writeXlsx('ac19-ratio-only.xlsx', [{ name: 'Sheet1', rows: ac19Only }]);
  expected['ac19-ratio-only.xlsx'] = {
    sheets: [
      {
        sheetName: 'Sheet1',
        status: 'has_data',
        insights: [],
        insightStatus: 'no_metric_no_dimension',
      },
    ],
  };

  // AC20：仅数值列
  const ac20 = [
    ['销售额', '成本'],
    [100, 60],
    [200, 120],
    [300, 180],
    [400, 240],
  ];
  writeXlsx('ac20-numeric-only.xlsx', [{ name: 'Sheet1', rows: ac20 }]);
  expected['ac20-numeric-only.xlsx'] = { sheets: [independentlyAnalyze('Sheet1', ac20)] };

  // 重复列名（C 列与 F 列）
  const dup = [
    ['区域', '品类', '销售额', '门店', '备注', '销售额'],
    ['华东', '数码', 100, '门店1', '备注1', 50],
    ['华北', '数码', 200, '门店2', '备注2', 60],
    ['华东', '家居', 300, '门店3', '备注3', 70],
    ['华南', '家居', 400, '门店4', '备注4', 80],
  ];
  writeXlsx('dup-columns.xlsx', [{ name: 'Sheet1', rows: dup }]);
  expected['dup-columns.xlsx'] = { sheets: [independentlyAnalyze('Sheet1', dup)] };

  // totalM < 0
  const totalmNeg = [
    ['区域', '销售额'],
    ['华东', 100],
    ['华北', -100],
    ['华南', -60],
    ['华北', -40],
  ];
  writeXlsx('totalm-negative.xlsx', [{ name: '退货明细', rows: totalmNeg }]);
  expected['totalm-negative.xlsx'] = { sheets: [independentlyAnalyze('退货明细', totalmNeg)] };

  // 日期序列号（带日期格式）
  const dateSerialRows = [
    ['日期', '数值'],
    [{ dateSerial: 45296 }, 10],
    [{ dateSerial: 45297 }, 20],
    [{ dateSerial: 45298 }, 30],
  ];
  writeXlsx('date-serial.xlsx', [{ name: 'Sheet1', rows: dateSerialRows }]);
  expected['date-serial.xlsx'] = { sheets: [independentlyAnalyze('Sheet1', [[ '日期', '数值' ], ['2024-01-05', 10], ['2024-01-06', 20], ['2024-01-07', 30]])] };

  // 跨行合并表头
  const merged = [
    ['区域', '销售情况', null],
    [null, '销售额', '销量'],
    ['华东', 100, 5],
    ['华北', 200, 8],
  ];
  writeXlsx('merged-header.xlsx', [{ name: 'Sheet1', rows: merged, opts: { merges: ['A1:A2', 'B1:C1'] } }]);
  expected['merged-header.xlsx'] = {
    sheets: [{ sheetName: 'Sheet1', status: 'has_data', warnings_includes: 'MERGED_HEADER_UNSUPPORTED' }],
  };

  // .xls（BIFF8）样本
  const xlsWb = XLSX.utils.book_new();
  const xlsWs = XLSX.utils.aoa_to_sheet([
    ['区域', '销售额'],
    ['华东', 100],
    ['华北', 200],
    ['华东', 50],
  ]);
  XLSX.utils.book_append_sheet(xlsWb, xlsWs, 'Sheet1');
  const xlsBuf = XLSX.write(xlsWb, { type: 'buffer', bookType: 'biff8' });
  fs.writeFileSync(path.join(fixturesDir, 'sample-biff8.xls'), xlsBuf);
  expected['sample-biff8.xls'] = {
    sheets: [
      independentlyAnalyze('Sheet1', [
        ['区域', '销售额'],
        ['华东', 100],
        ['华北', 200],
        ['华东', 50],
      ]),
    ],
  };

  fs.writeFileSync(path.join(fixturesDir, 'expected.json'), `${JSON.stringify(expected, null, 2)}\n`);
  console.log(`已生成 ${Object.keys(expected).length} 组夹具期望与 fixtures 到 tests/fixtures/`);
}

/* --------------------------- 性能夹具流式 XLSX 写入 --------------------------- */

function writeStreamingXlsx(filePath, spec) {
  // 注意：使用 fflate zipSync 生成标准（非流式 data descriptor）ZIP，确保 SheetJS 可读取本地头大小字段；
  // 分块编码 XML 后一次压缩，夹具脚本在 Node 中运行（不进入浏览器包），一次性生成到未提交目录。
  const enc = new TextEncoder();
  const files = {};
  let decompressedBytes = 0;
  const addFileStored = (name, text) => {
    const bytes = enc.encode(text);
    decompressedBytes += bytes.length;
    files[name] = bytes;
    return bytes.length;
  };

  const longText = spec.form === 'long_text';
  const seedBase = spec.seed ?? 1;

  // 共享字符串表（真实 Excel 结构：重复文本只存一次，显著降低解压体积/文件体积）
  const dateStrings = [];
  for (let m = 1; m <= 12; m += 1) {
    for (let d = 1; d <= 28; d += 1) dateStrings.push(`2024-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  }
  const storeStrings = Array.from({ length: 20 }, (_, k) => `门店${String(k + 1).padStart(2, '0')}`);
  const ownerStrings = Array.from({ length: 20 }, (_, k) => `负责人${k + 1}`);
  const remarkStrings = Array.from({ length: 10 }, (_, k) => `备注${k + 1}`);
  const headers = ['日期', '区域', '门店', '品类', '销量', '销售额', '成本', '利润率', '负责人', '备注'];
  const stringTable = [
    ...headers,
    ...dateStrings,
    ...REGIONS,
    ...storeStrings,
    ...CATEGORIES,
    ...ownerStrings,
    ...remarkStrings,
  ];
  const stringIndex = new Map(stringTable.map((v, i) => [v, i]));
  const idx = (v) => {
    const i = stringIndex.get(v);
    if (i === undefined) throw new Error(`string not registered: ${v}`);
    return i;
  };
  const totalStringCells = (spec.rows + 1) * (longText ? 5 : 6);

  addFileStored(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`,
  );
  addFileStored(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
  );
  addFileStored(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="销售明细" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
  );
  addFileStored(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`,
  );
  addFileStored('xl/styles.xml', STYLES_XML);

  const sheetParts = [];
  let sheetUncompressed = 0;
  const pushSheet = (text) => {
    const bytes = enc.encode(text);
    sheetUncompressed += bytes.length;
    sheetParts.push(bytes);
  };

  const rows = spec.rows;
  const cols = 10;
  const sCell = (ref, value) => `<c r="${ref}" t="s"><v>${idx(value)}</v></c>`;
  pushSheet(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:J${rows + 1}"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><sheetData><row r="1">${headers
      .map((h, c) => sCell(`${colLetter(c)}1`, h))
      .join('')}</row>`,
  );

  const remarkLen = spec.remarkLen ?? (longText ? 1500 : 0);
  const batchSize = 2000;
  let batch = [];
  for (let i = 0; i < rows; i += 1) {
    const r = i + 2;
    // 业务上相关字段（销量/销售额/成本/利润率）采用确定性低熵公式，贴近真实报表的压缩特性
    const qty = 1 + (i % 200);
    const salesInt = 100 + ((i * 37 + seedBase) % 4900);
    const sales = String(salesInt);
    const cost = String(Math.floor(salesInt * 0.62));
    const profitRate = (5 + (i % 30)) / 100;
    const dateVal = dateStrings[(i * 11) % 84];
    const storeVal = storeStrings[(i + seedBase) % 20];
    const ownerVal = ownerStrings[i % 20];
    let remarkCell;
    if (longText) {
      // 长文本形态：确定性伪随机中文字符（约 1024 字表），在 ~18 MiB 文件体积下控制解压体积与浏览器峰值内存
      let z = (Math.imul(i + seedBase, 2654435761) + 0x9e3779b9) >>> 0 || 1;
      let text = '';
      for (let k = 0; k < remarkLen; k += 1) {
        z ^= z << 13;
        z >>>= 0;
        z ^= z >>> 17;
        z ^= z << 5;
        z >>>= 0;
        text += String.fromCharCode(0x4e00 + (z % 1024));
      }
      remarkCell = `<c r="J${r}" t="inlineStr"><is><t>${text}</t></is></c>`;
    } else {
      remarkCell = sCell(`J${r}`, remarkStrings[(i + seedBase) % 10]);
    }
    const cells =
      sCell(`A${r}`, dateVal) +
      sCell(`B${r}`, REGIONS[i % 4]) +
      sCell(`C${r}`, storeVal) +
      sCell(`D${r}`, CATEGORIES[i % 4]) +
      `<c r="E${r}"><v>${qty}</v></c>` +
      `<c r="F${r}"><v>${sales}</v></c>` +
      `<c r="G${r}"><v>${cost}</v></c>` +
      `<c r="H${r}"><v>${profitRate.toFixed(2)}</v></c>` +
      sCell(`I${r}`, ownerVal) +
      remarkCell;
    batch.push(`<row r="${r}">${cells}</row>`);
    if (batch.length >= batchSize) {
      pushSheet(batch.join(''));
      batch = [];
    }
  }
  if (batch.length) pushSheet(batch.join(''));
  pushSheet('</sheetData></worksheet>');
  files['xl/worksheets/sheet1.xml'] = new Uint8Array(Buffer.concat(sheetParts));
  decompressedBytes += sheetUncompressed;

  const sstItems = stringTable.map((v) => `<si><t>${v}</t></si>`).join('');
  addFileStored(
    'xl/sharedStrings.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${totalStringCells}" uniqueCount="${stringTable.length}">${sstItems}</sst>`,
  );
  const buf = Buffer.from(zipSync(files, { level: 6 }));
  fs.writeFileSync(filePath, buf);
  return {
    rows,
    cols,
    totalCells: rows * cols,
    fileBytes: buf.length,
    decompressedBytes,
    sheetCount: 1,
    form: spec.form ?? 'realistic',
  };
}

function buildPerfFixtures(outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const specs = [
    { file: 'perf-5mb-realistic.xlsx', rows: 110000, form: 'realistic', seed: 1 },
    { file: 'perf-18mb-realistic.xlsx', rows: 400000, form: 'realistic', seed: 2 },
    { file: 'perf-20mb-realistic.xlsx', rows: 438000, form: 'realistic', seed: 3 },
    { file: 'perf-18mb-longtext.xlsx', rows: 20000, form: 'long_text', seed: 4, remarkLen: 510 },
  ];
  const metadata = [];
  for (const spec of specs) {
    const filePath = path.join(outDir, spec.file);
    const meta = writeStreamingXlsx(filePath, spec);
    metadata.push({ fixture: spec.file, ...meta });
    console.log(`生成 ${spec.file}: ${meta.rows} 行 × ${meta.cols} 列, file=${(meta.fileBytes / 1024 / 1024).toFixed(2)} MiB, decompressed=${(meta.decompressedBytes / 1024 / 1024).toFixed(2)} MiB`);
  }
  // AC9 超限夹具（21 MiB 占位，上传前校验仅检查大小/扩展名）
  const overPath = path.join(outDir, 'ac9-over-20mb.xlsx');
  const overBuf = Buffer.alloc(21 * 1024 * 1024, 0x41);
  overBuf.write('PK\x03\x04', 0, 'binary');
  fs.writeFileSync(overPath, overBuf);
  metadata.push({ fixture: 'ac9-over-20mb.xlsx', fileBytes: overBuf.length, form: 'oversize' });
  fs.writeFileSync(path.join(outDir, 'metadata.json'), `${JSON.stringify(metadata, null, 2)}\n`);
  console.log(`性能夹具元数据已写入 ${path.join(outDir, 'metadata.json')}`);
}

const args = process.argv.slice(2);
if (args.includes('--perf')) {
  const idx = args.indexOf('--perf');
  const dirArg = args[idx + 1];
  const outDir = dirArg ? path.resolve(dirArg) : path.join(repoRoot, 'tests', 'perf', 'generated');
  buildPerfFixtures(outDir);
} else {
  buildFixtures();
}
