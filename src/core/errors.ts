import { ERROR_MESSAGES } from '../copy/zh-CN';
import type { ErrorCode, SerializedError } from './types';

/** 所有预期错误的统一异常类型：携带错误码与用户可见文案 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly detail?: string;

  constructor(code: ErrorCode, detail?: string) {
    super(ERROR_MESSAGES[code] ?? code);
    this.name = 'AppError';
    this.code = code;
    this.detail = detail;
  }
}

/** 管线/主线程边界统一序列化错误，不展示堆栈 */
export function serializeError(err: unknown): SerializedError {
  if (err instanceof AppError) {
    return err.detail ? { code: err.code, message: err.message, detail: err.detail } : { code: err.code, message: err.message };
  }
  return {
    code: 'INTERNAL_ERROR',
    message: ERROR_MESSAGES.INTERNAL_ERROR,
    detail: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
  };
}

/** 可重试错误：保留 File，重试无需重新选择文件 */
export const RETRYABLE_ERROR_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'TIMEOUT',
  'WORKER_FAILED',
  'INTERNAL_ERROR',
]);

export function isRetryableErrorCode(code: ErrorCode): boolean {
  return RETRYABLE_ERROR_CODES.has(code);
}

export function errorMessageFor(code: ErrorCode): string {
  return ERROR_MESSAGES[code] ?? ERROR_MESSAGES.INTERNAL_ERROR;
}
