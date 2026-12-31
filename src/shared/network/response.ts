import { getObjectValue } from '../../ts/object';

/** 上传及 SSE 错误响应继续使用同步转换。 */
export type ResponseTransformer<Input = unknown, Output = Input> = {
  /** 响应数据的转换。 */
  transformResponse?: (response: Input) => Output;
};

/** 普通 HTTP 请求的当次响应信息。 */
export type TransformResponseContext = {
  /** 响应头名称统一为小写。 */
  readonly header: Record<string, unknown>;
  readonly statusCode: number;
  /** 当前请求尝试序号，从 1 开始。 */
  readonly attempt: number;
  /** 当前是否还有重试次数。 */
  readonly canRetry: boolean;
};

export type RequestResponseTransformer<Input = unknown, Output = Input> = {
  /** 在判断业务状态前转换响应，支持原有单参数同步函数。 */
  transformResponse?: (response: Input, context: TransformResponseContext) => Output | Promise<Output>;
  /** 仅在还有重试次数时调用，接收转换后的完整响应。 */
  shouldRetry?: (response: Output, context: TransformResponseContext) => boolean | Promise<boolean>;
  /** 首次发送之外允许的重试次数，默认 0。 */
  maxRetries?: number;
};

/** 普通 HTTP 请求的最终响应，独立于日志和业务字段提取。 */
export type ResponseInfo = {
  readonly statusCode: number;
  /** 响应头名称统一为小写。 */
  readonly header: Readonly<Record<string, unknown>>;
  /** 转换后的完整正文，尚未按 resKey 提取。无法完成转换时为 undefined。 */
  readonly data: unknown;
};

/** 保留动态开关和二次封装的类型兼容性。SSE 重连由 reconnect 独立控制。 */
export type RequestResponseOptions<Input> = RequestResponseTransformer<Input> & {
  /** 只观察最终 HTTP 响应。缓存命中、取消、网络失败及 SSE 不触发。 */
  onResponse?: (response: ResponseInfo) => void;
  enableChunked?: boolean;
};

/** 响应字段路径。可声明多个候选路径，按顺序取第一个非 null、非 undefined 的值。 */
export type ResponseKey = string | readonly string[];

/** API 业务响应字段配置。 */
export type ApiResponseConfig = {
  /** 接口返回响应数据的字段，支持点路径或候选路径数组；配置 false 时返回完整响应。 */
  resKey: ResponseKey | false;
  /** 接口返回响应消息的字段，支持点路径或候选路径数组。 */
  msgKey: ResponseKey;
  /** 接口返回响应状态码的字段，支持点路径或候选路径数组。 */
  codeKey: ResponseKey;
  /** 接口返回成功状态码的字段，支持点路径或候选路径数组；不配置时使用 codeKey。 */
  successKey?: ResponseKey;
  /** 成功状态码 */
  successCode: readonly (number | string)[];
  /** 登录过期状态码 */
  reloginCode: readonly (number | string)[];
};

/** API 业务响应字段的可选配置。 */
export type ApiResponseConfigOptions = Partial<ApiResponseConfig>;

/** 按响应字段路径读取值；传入候选路径数组时，按顺序返回第一个非 null、非 undefined 的值。 */
export function getResponseValue(response: unknown, key: ResponseKey | undefined): unknown {
  if (Array.isArray(key)) {
    for (const candidate of key) {
      const value = getObjectValue(response, candidate);
      if (value !== undefined && value !== null) return value;
    }
    return undefined;
  }

  return key === undefined ? undefined : getObjectValue(response, key);
}

/** 按 resKey 提取业务结果；未配置、配置为 false 或响应不是对象时返回完整响应。 */
export function getResponseResult(response: unknown, resKey: ResponseKey | false | undefined) {
  if (!response || !resKey || typeof response !== 'object') return response;
  return getResponseValue(response, resKey);
}
