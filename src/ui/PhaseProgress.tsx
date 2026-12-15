import type { JSX } from 'react';
import { UI_TEXT } from '../copy/zh-CN';
import type { PhaseState } from '../state/analysisReducer';

export interface PhaseProgressProps {
  fileName: string;
  phases: PhaseState[];
}

/** 处理阶段进度（含大文件等待提示）；aria-live 便于辅助技术感知状态变化 */
export function PhaseProgress({ fileName, phases }: PhaseProgressProps): JSX.Element {
  return (
    <section className="phase-section" data-testid="phase-progress" aria-live="polite">
      <h2 className="section-title">{UI_TEXT.processingTitle}</h2>
      <p className="file-name" data-testid="processing-file-name">
        {UI_TEXT.currentFile}：{fileName}
      </p>
      <ol className="phase-list">
        {phases.map((phase) => (
          <li
            key={`${phase.key}-${phase.sheetIndex ?? ''}`}
            className={`phase-item phase-${phase.status}`}
            data-testid={`phase-${phase.key}${phase.sheetIndex !== undefined ? `-${phase.sheetIndex}` : ''}`}
            data-status={phase.status}
          >
            <span className="phase-label">{phase.label}</span>
            <span className="phase-status">{UI_TEXT.phaseStatus[phase.status]}</span>
          </li>
        ))}
      </ol>
      <p className="wait-hint" data-testid="wait-hint">
        {UI_TEXT.waitHint}
      </p>
    </section>
  );
}
