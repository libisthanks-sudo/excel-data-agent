import { useEffect, useState, type JSX } from 'react';
import { UI_TEXT } from '../copy/zh-CN';
import { MAX_HEADER_ROW } from '../core/types';

export interface HeaderRowControlProps {
  value: number;
  onReparse: (headerRow: number) => void;
  disabled?: boolean;
}

/** 表头行选择控件（1–10）与「重新解析」按钮 */
export function HeaderRowControl({ value, onReparse, disabled = false }: HeaderRowControlProps): JSX.Element {
  const [selected, setSelected] = useState(value);
  useEffect(() => {
    setSelected(value);
  }, [value]);

  const options: number[] = [];
  for (let i = 1; i <= MAX_HEADER_ROW; i += 1) options.push(i);

  return (
    <div className="header-row-control" data-testid="header-row-control">
      <label htmlFor="header-row-select">{UI_TEXT.headerRowLabel}</label>
      <select
        id="header-row-select"
        data-testid="header-row-select"
        value={selected}
        disabled={disabled}
        onChange={(e) => setSelected(Number(e.target.value))}
      >
        {options.map((n) => (
          <option key={n} value={n}>
            {n} 行
          </option>
        ))}
      </select>
      <button
        type="button"
        className="secondary-button"
        data-testid="reparse-button"
        disabled={disabled}
        onClick={() => onReparse(selected)}
      >
        {UI_TEXT.reparseButton}
      </button>
    </div>
  );
}
