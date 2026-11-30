import PolyfillTextDecoder from '../../ts/buffer/PolyfillTextDecoder';
import { getResponseValue, type ApiResponseConfigOptions } from './response';

/** 二进制成功时保留原始正文，仅将明确的业务错误交回现有错误处理链。 */
export function resolveArrayBufferResponse(
  response: unknown,
  config: ApiResponseConfigOptions,
  header?: Record<string, unknown>,
  httpStatus?: number,
) {
  const httpFailed = httpStatus !== undefined && (httpStatus < 200 || httpStatus >= 300);
  let candidate = response;
  if (response instanceof ArrayBuffer) {
    const contentTypeKey = Object.keys(header || {}).find(
      (key) => key.toLowerCase() === 'content-type',
    );
    const contentType = String(contentTypeKey ? header?.[contentTypeKey] : '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    const decoder =
      typeof TextDecoder === 'undefined' ? new PolyfillTextDecoder() : new TextDecoder();
    // 正常文件只探测少量字节；缺失或错误的 Content-Type 仍兼容对象形式的 JSON 错误。
    const prefix = decoder
      .decode(new Uint8Array(response, 0, Math.min(response.byteLength, 64)))
      .replace(/^\uFEFF/, '')
      .trimStart();
    if (
      httpFailed ||
      contentType === 'application/json' ||
      contentType.endsWith('+json') ||
      prefix.startsWith('{')
    ) {
      try {
        candidate = JSON.parse(decoder.decode(response).replace(/^\uFEFF/, ''));
      } catch {
        // 正文可能是合法的文本或二进制文件，不把探测解析失败当作业务失败。
      }
    }
  } else if (typeof response === 'string') {
    try {
      candidate = JSON.parse(response.replace(/^\uFEFF/, ''));
    } catch {
      // HTTP 异常正文也可能是纯文本，仍由 HTTP 状态决定失败。
    }
  }

  const businessResponse = candidate instanceof ArrayBuffer ? undefined : candidate;
  const code = getResponseValue(businessResponse, config.codeKey);
  const success = config.successKey ? getResponseValue(businessResponse, config.successKey) : code;
  const hasCode =
    (code !== undefined && code !== null) || (success !== undefined && success !== null);
  const businessFailed =
    hasCode && !(config.successCode || []).includes(success as string | number);
  const isRelogin = businessFailed && (config.reloginCode || []).includes(code as string | number);
  const msg = String(
    getResponseValue(candidate, config.msgKey) ?? (httpFailed ? `HTTP Error ${httpStatus}` : ''),
  );

  return {
    // JSON 文件包含业务成功码时也不能提取 data，必须保留调用方要求的原始字节。
    res: httpFailed || businessFailed ? candidate : response,
    success: !httpFailed && !businessFailed,
    businessCode: httpFailed || businessFailed ? code : undefined,
    isRelogin,
    msg,
    httpFailed,
    error: httpFailed && !businessFailed ? new Error(msg) : undefined,
  };
}
