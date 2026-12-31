import { cloneDeep, isPlainObject } from 'es-toolkit';
import { startTimer, type Timer } from '../../ts/time';
import { runRequestEffect } from './requestLog';
import type { ResponseInfo, TransformResponseContext } from './response';

export function createResponseContext(
  header: Record<string, unknown> = {},
  statusCode: number,
  attempt: number,
  canRetry: boolean,
): TransformResponseContext {
  const normalized: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(header)) normalized[key.toLowerCase()] = header[key];
  return Object.freeze({ header: normalized, statusCode, attempt, canRetry });
}

/** 不等待观察回调，也不让其异常覆盖原请求的结果。 */
export function notifyResponse(
  onResponse: ((response: ResponseInfo) => void) | undefined,
  { statusCode, header }: TransformResponseContext,
  data: unknown,
) {
  if (onResponse) runRequestEffect(() => onResponse({ statusCode, header, data }));
}

/** 仅在允许重发时保存原始请求，并为每次转换提供独立副本。 */
export function copyRequestData(data: unknown): unknown {
  if (typeof FormData !== 'undefined' && data instanceof FormData) {
    const copy = new FormData();
    data.forEach((value, key) => copy.append(key, value));
    return copy;
  }
  if (typeof URLSearchParams !== 'undefined' && data instanceof URLSearchParams) return new URLSearchParams(data);
  return isPlainObject(data) || Array.isArray(data) || data instanceof ArrayBuffer || ArrayBuffer.isView(data)
    ? cloneDeep(data) : data;
}

/** 每个逻辑请求独享。调用底层请求 API 时计数，钩子耗时不计入网络耗时。 */
export function createRequestAttempts<D>(data: D, maxRetries = 0) {
  let count = 0;
  let original: unknown;
  let timer: Timer | undefined;
  return {
    get count() {
      return count;
    },
    prepare(): D {
      if (!Number.isSafeInteger(maxRetries) || maxRetries < 0)
        throw new TypeError('maxRetries must be a non-negative safe integer');
      if (!maxRetries) return data;
      if (!count) original = copyRequestData(data);
      return copyRequestData(original) as D;
    },
    start(captureLog: boolean) {
      count++;
      if (!captureLog) return;
      const previous = timer?.end();
      const current = startTimer();
      if (!previous) {
        timer = current;
        return current;
      }
      const startMs = previous.startMs;
      timer = {
        startMs,
        end() {
          const { endMs, durationMs } = current.end();
          return { startMs, endMs, durationMs: previous.durationMs + durationMs };
        },
      };
      return timer;
    },
    context(header: Record<string, unknown> | undefined, statusCode: number) {
      return createResponseContext(header, statusCode, count, count <= maxRetries);
    },
  };
}
