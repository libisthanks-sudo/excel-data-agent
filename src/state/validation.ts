import type { ErrorCode } from '../core/types';
import { MAX_FILE_BYTES } from '../core/types';

/**
 * 主线程上传前快速校验（不启动 Worker）：
 * 扩展名必须为 .xlsx / .xls（大小写不敏感）→ file.size === 0 → 超过 20 MiB。
 */
export function validateFileMeta(meta: { name: string; size: number }): ErrorCode | null {
  if (!/\.(xlsx|xls)$/i.test(meta.name)) return 'UNSUPPORTED_FILE_TYPE';
  if (meta.size === 0) return 'CORRUPT_FILE';
  if (meta.size > MAX_FILE_BYTES) return 'FILE_TOO_LARGE';
  return null;
}
