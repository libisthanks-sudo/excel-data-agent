import type { JSX } from 'react';
import { UI_TEXT } from '../copy/zh-CN';
import { formatCount, formatNumber, formatRatioPercent } from '../core/format/numbers';
import type { SheetAnalysis } from '../core/types';

export interface InsightListProps {
  sheet: SheetAnalysis;
}

/** 洞察区：每个 Sheet 独立展示；文本由分析层生成、原样渲染（不二次拼接） */
export function InsightList({ sheet }: InsightListProps): JSX.Element {
  if (sheet.status === 'no_data') {
    return <section className="insight-section" data-testid="insight-section" />;
  }
  return (
    <section className="insight-section" data-testid="insight-section">
      <h4 className="subsection-title">{UI_TEXT.insightsTitle}</h4>
      {sheet.insightStatus === 'no_metric_no_dimension' ? (
        <p className="no-insight-text" data-testid="no-insight-text">
          {UI_TEXT.noMetricNoDimension}
        </p>
      ) : (
        <ul className="insight-list" data-testid="insight-list">
          {sheet.insights.map((insight) => (
            <li key={`${insight.kind}-${insight.order}`} className="insight-item" data-testid="insight-item">
              {insight.text}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export interface OverviewPanelProps {
  sheets: SheetAnalysis[];
}

/** 概览面板：每个 Sheet 一张卡片 */
export function OverviewPanel({ sheets }: OverviewPanelProps): JSX.Element {
  return (
    <section className="overview-section" data-testid="overview-panel">
      <h2 className="section-title">{UI_TEXT.overviewTitle}</h2>
      {sheets.map((sheet) => (
        <SheetCard key={`${sheet.sheetIndex}-${sheet.name}`} sheet={sheet} />
      ))}
    </section>
  );
}

export function SheetCard({ sheet }: { sheet: SheetAnalysis }): JSX.Element {
  return (
    <article className="sheet-card" data-testid={`sheet-card-${sheet.sheetIndex}`}>
      <header className="sheet-header">
        <h3 className="sheet-title" data-testid="sheet-name">
          {UI_TEXT.sheetLabel}：{sheet.name}
        </h3>
        <p className="sheet-meta" data-testid="sheet-meta">
          {UI_TEXT.headerRowInfo}：{sheet.headerRow} 行
          {sheet.status === 'has_data' ? (
            <>
              <span className="meta-sep"> · </span>
              {UI_TEXT.rowsLabel}：{formatCount(sheet.dataRowCount)}
              <span className="meta-sep"> · </span>
              {UI_TEXT.colsLabel}：{formatCount(sheet.columns.length)}
              <span className="meta-sep"> · </span>
              {UI_TEXT.skippedRowsNote.replace('{n}', formatCount(sheet.skippedEmptyRows))}
              {sheet.skippedUnnamedEmptyCols > 0 ? (
                <>
                  <span className="meta-sep"> · </span>
                  {UI_TEXT.skippedUnnamedColsNote.replace('{n}', formatCount(sheet.skippedUnnamedEmptyCols))}
                </>
              ) : null}
            </>
          ) : null}
        </p>
      </header>

      {sheet.status === 'no_data' ? (
        <p className="no-data-text" data-testid="no-data-text">
          {UI_TEXT.noData}
        </p>
      ) : (
        <>
          {sheet.warnings.length > 0 ? (
            <section className="warning-section" data-testid="warning-section">
              <h4 className="subsection-title">{UI_TEXT.warningsTitle}</h4>
              <ul className="warning-list">
                {sheet.warnings.map((w, i) => (
                  <li key={`${w.code}-${w.columnIndex ?? i}`} className="warning-item" data-testid={`warning-${w.code}`}>
                    {w.message}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <div className="table-wrapper">
            <table className="column-table" data-testid="column-table">
              <thead>
                <tr>
                  <th scope="col">{UI_TEXT.columnHeaderName}</th>
                  <th scope="col">{UI_TEXT.columnHeaderType}</th>
                  <th scope="col">{UI_TEXT.columnHeaderMissing}</th>
                  <th scope="col">{UI_TEXT.columnHeaderStats}</th>
                </tr>
              </thead>
              <tbody>
                {sheet.columns.map((col) => (
                  <tr key={`${col.index}-${col.excelLetter}`} data-testid={`column-row-${col.index}`}>
                    <td className="col-name">
                      <span className="display-name">{col.displayName}</span>
                      {col.isNamedEmpty ? (
                        <span className="badge" data-testid="empty-column-badge">
                          {UI_TEXT.emptyColumnBadge}
                        </span>
                      ) : null}
                    </td>
                    <td>{UI_TEXT.typeNames[col.type]}</td>
                    <td>
                      {formatCount(col.missingCount)}（
                      {col.missingRate ? formatRatioPercent(col.missingRate) : '0.0'}%）
                    </td>
                    <td>{col.type === 'numeric' && col.numeric ? <NumericCell numeric={col.numeric} /> : null}
                      {col.type === 'text' && col.topValues ? <TopValuesCell topValues={col.topValues} /> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <InsightList sheet={sheet} />
        </>
      )}
    </article>
  );
}

function NumericCell({ numeric }: { numeric: NonNullable<SheetAnalysis['columns'][number]['numeric']> }): JSX.Element {
  return (
    <div className="numeric-stats" data-testid="numeric-stats">
      <div className="numeric-line">
        {UI_TEXT.sumLabel} {formatNumber(numeric.sum)}；{UI_TEXT.meanLabel} {formatNumber(numeric.mean)}；
        {UI_TEXT.minLabel} {formatNumber(numeric.min)}；{UI_TEXT.maxLabel} {formatNumber(numeric.max)}
      </div>
      <div className="numeric-line">
        {UI_TEXT.participatingLabel}：{formatCount(numeric.participatingRows)} 行
      </div>
    </div>
  );
}

function TopValuesCell({ topValues }: { topValues: NonNullable<SheetAnalysis['columns'][number]['topValues']> }): JSX.Element {
  return (
    <ul className="top-values" data-testid="top-values">
      {topValues.map((tv) => (
        <li key={tv.value} className="top-value-item">
          {tv.value} × {formatCount(tv.count)}（{formatRatioPercent(tv.ratio)}%）
        </li>
      ))}
    </ul>
  );
}
