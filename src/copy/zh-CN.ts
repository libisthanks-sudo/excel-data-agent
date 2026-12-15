export const UI_TEXT = {
  appTitle: 'Excel 数据洞察',
  appSubtitle: '上传 Excel 文件，在本机浏览器内完成解析、数据概览与规则化洞察。文件不会离开这台电脑。',
  uploadHint: '选择或拖入 .xlsx / .xls 文件（不超过 20 MB）',
  uploadButton: '选择 Excel 文件',
  restartButton: '重新开始 / 上传新文件',
  processingTitle: '正在处理',
  currentFile: '当前文件',
  retryButton: '重试',
  reparseButton: '重新解析',
  headerRowLabel: '表头行',
  headerRowSuffix: '行',
  confirmButton: '确认',
  cancelButton: '取消',
  confirmClearMessage: '将清除当前数据，是否继续？',
  clearedToast: '已清除 / 已重新开始',
  noData: '无数据',
  noMetricNoDimension: '未识别到可汇总的数值指标或可分组维度，仅展示概览',
  waitHint: '文件越大处理时间越长，请耐心等待（最长等待 90 秒）；超时可重试或拆分文件。',
  phasesTitle: '处理阶段',
  overviewTitle: '数据概览',
  insightsTitle: '洞察',
  warningsTitle: '数据质量提示',
  sheetLabel: 'Sheet',
  headerRowInfo: '识别到的表头行',
  rowsLabel: '数据行数',
  colsLabel: '列数',
  skippedRowsLabel: '已跳过空行',
  skippedUnnamedColsLabel: '无列名空列',
  skippedRowsPrefix: '已跳过',
  skippedRowsSuffix: '行空行',
  skippedUnnamedColsPrefix: '已跳过',
  skippedUnnamedColsSuffix: '列无列名空列',
  emptyColumnBadge: '空列',
  missingLabel: '缺失',
  participatingLabel: '参与统计行数',
  sumLabel: '合计',
  meanLabel: '均值',
  minLabel: '最小值',
  maxLabel: '最大值',
  topValuesLabel: '常见取值 Top 3',
  typeLabel: '推断类型',
  columnHeaderName: '列名',
  columnHeaderType: '类型',
  columnHeaderMissing: '缺失值',
  columnHeaderStats: '统计 / Top 3',
  noRowsHint: '未识别到数据行',
  internalErrorTitle: '页面遇到意外错误',
  internalErrorBody: '请重试或重新开始并上传文件。',
  reloadButton: '重新加载页面',
  errorTitle: '处理失败',
  fileInfoLabel: '文件',
  reuploadButton: '上传新文件',
  sheetEmptyHint: '该 Sheet 无数据',
  unnamedEmptyColsNote: '已跳过 {n} 列无列名空列',
  skippedRowsNote: '已跳过 {n} 行空行',
  skippedUnnamedColsNote: '已跳过 {n} 列无列名空列',
  phaseStatus: {
    pending: '等待',
    running: '进行中',
    done: '已完成',
    failed: '失败',
  },
  typeNames: {
    numeric: '数值',
    date: '日期',
    text: '文本',
    empty: '空列',
  },
  phaseLabels: {
    read: '读取文件',
    overview: '生成概览',
    insights: '生成洞察',
  },
  // 测试与校验相关
  allDataCleared: '已清除 / 已重新开始',
} as const;

/** 阶段标签（parse_sheet 需带序号） */
export function phaseLabel(key: 'read' | 'parse_sheet' | 'overview' | 'insights', sheetIndex?: number, sheetCount?: number): string {
  if (key === 'parse_sheet') {
    return `解析 Sheet ${(sheetIndex ?? 0) + 1}/${sheetCount ?? 1}`;
  }
  return UI_TEXT.phaseLabels[key];
}

/** 所有用户可见错误文案（含发生了什么 + 下一步指引） */
export const ERROR_MESSAGES: Record<string, string> = {
  UNSUPPORTED_FILE_TYPE: '请上传未加密的 .xlsx 或 .xls 文件，大小不超过 20 MB。',
  FILE_TOO_LARGE: '文件超过 20 MB 上限，请拆分文件后重新上传。',
  ENCRYPTED_FILE: '该文件已加密，无法解析。请上传未加密的 .xlsx 或 .xls 文件，大小不超过 20 MB。',
  CORRUPT_FILE: '文件内容为空、损坏或不是有效的 Excel 文件。请检查文件后重新上传未加密的 .xlsx 或 .xls 文件。',
  EMPTY_WORKBOOK: '工作簿中没有任何数据。请上传包含数据行的 Excel 文件。',
  FILE_TOO_COMPLEX: '文件内容过大或结构过于复杂，无法在本机完成解析。请拆分文件后重新上传。',
  TIMEOUT: '处理超时（超过 90 秒），已停止处理。请重试，或将文件拆分为更小的文件后重新上传。',
  WORKER_FAILED: '处理过程中发生意外错误，请重试。',
  INTERNAL_ERROR: '处理过程中发生错误，请重试；如仍失败请重新开始并上传文件。',
};

export const WARNING_TEXT = {
  HEADER_ANOMALY: (headerRow: number, conditions: string) =>
    `疑似表头识别异常：当前识别为第 ${headerRow} 行（触发条件：${conditions}）`,
  MERGED_HEADER_UNSUPPORTED: '检测到多级合并表头，本期不支持；请将表头整理为单行或手动指定表头行',
  MIXED_NON_NUMERIC: (displayName: string, count: number, examples: string) =>
    `${displayName}：含 ${count} 个非数值内容（如 ${examples}），未计入统计`,
  MISSING_RATE_HIGH: (displayName: string, percent: string) =>
    `${displayName}：空值占比 ${percent}%，超过 30%`,
  EMPTY_COLUMN: (displayName: string) => `${displayName}：空列`,
  PLACEHOLDER_COLUMN: (excelLetter: string, name: string) =>
    `列 ${excelLetter} 未填写表头，已使用占位列名「${name}」`,
};
