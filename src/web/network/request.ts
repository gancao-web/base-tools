import { isPlainObject } from 'es-toolkit';
import { createRequestAttempts } from '../../shared/network/requestRetry';
import { createLogSnapshot } from '../../shared/network/logSnapshot';
import { resolveArrayBufferResponse } from '../../shared/network/arrayBufferResponse';
import { getBaseToolsConfig } from '../config';
import { type MessageCallback } from '../../ts/buffer/SSEParser';
import {
  createSseParser,
  getSseResponseFailure,
  isSseResponseHeader,
  type SseTaskControl,
} from '../../shared/network/sse';
import {
  createFetchRequest,
  filterRequestData,
  filterRequestHeader,
  getCacheHeaders,
  handleFetchStreamResponse,
  parseFetchResponse,
  type SseTask,
} from '../../shared/network/fetch';
import {
  getResponseResult,
  getResponseValue,
  type ApiResponseConfig,
  type RequestResponseOptions,
} from '../../shared/network/response';
import {
  runRequestEffect,
  writeRequestLog,
  type RequestFailureStage,
  type RequestFailureCode,
  type RequestLogOptions,
} from '../../shared/network/requestLog';
import { requestReconnectingSse } from '../../shared/network/sseReconnect';
import { createSseFetchTransport } from '../../shared/network/sseFetchTransport';
import type { Timer } from '../../ts/time';
import type { ApiTaskConfig } from '../../shared/network/action';
import type { SseReconnectConfig } from '../../shared/network/sseReconnectTypes';

export { filterRequestData, filterRequestHeader } from '../../shared/network/fetch';

/** 请求方法类型 */
export type RequestMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'DELETE'
  | 'CONNECT'
  | 'HEAD'
  | 'OPTIONS'
  | 'TRACE'
  | 'PATCH';

/**
 * 请求参数类型
 * 包含 fetch 原生支持的 BodyInit 类型，以及支持自动 JSON 序列化的对象和数组
 */
export type RequestData =
  | string
  | ArrayBuffer
  | ArrayBufferView
  | Blob
  | FormData
  | URLSearchParams
  | ReadableStream<Uint8Array>
  | Record<string, unknown>
  | unknown[]
  | null;

/**
 * 响应数据类型
 */
export type ResponseData = string | ArrayBuffer | Blob | Record<string, unknown> | unknown[] | null;

type RequestResponseConfig = ApiResponseConfig & RequestResponseOptions<ResponseData>;

/** 请求前转换上下文 */
export type TransformRequestContext<D extends RequestData = RequestData> = {
  url: string;
  method: RequestMethod;
  header: Record<string, string>;
  data?: D;
};

/** 请求前转换结果 */
export type TransformRequestResult<D extends RequestData = RequestData> = Partial<
  Pick<TransformRequestContext<D>, 'url' | 'header' | 'data'>
>;

/**
 * 发起请求的配置 (对外,参数可选)
 */
export type RequestConfig<D extends RequestData = RequestData> = Partial<RequestConfigBase<D>>;

/**
 * 自定义请求的配置 (接口字段参数必填)
 */
export type RequestConfigBase<D extends RequestData = RequestData> = RequestResponseConfig &
  SseReconnectConfig &
  ApiTaskConfig<RequestTask> & {
    /** 接口地址 */
    url: string;

    /** 请求方法 */
    method?: RequestMethod;

    /** 请求头(会自动过滤undefined, null, "";不过滤0和false; 数字和布尔值会自动转换为字符串) */
    header?: Record<string, string | number | boolean | null | undefined>;

    /** 请求参数 */
    data?: D;

    /** 超时时间 (毫秒), 默认 60000；0 表示不设超时。 */
    timeout?: number;

    /** 原生 Fetch 配置扩展 */
    fetchOptions?: Omit<RequestInit, 'method' | 'headers' | 'body' | 'signal'>;

    /** 响应类型 (默认 json, enableChunked为true时忽略)；arraybuffer 原样返回文件并自动识别业务错误。 */
    responseType?: 'text' | 'arraybuffer' | 'json';

    /** 响应数据的缓存时间, 单位毫秒。仅在成功时缓存；仅缓存在内存，应用退出,缓存消失。(默认0,不开启缓存) */
    cacheTime?: number;

    /** 仅在生成缓存键时忽略指定请求头，名称不区分大小写。 */
    cacheIgnoreHeaders?: readonly string[];

    /** 是否提示接口异常 (默认true) */
    toastError?: boolean;

    /** 是否显示进度条: 支持字符串,自定义文本 (默认true) */
    showLoading?: boolean | string;

    /** 日志附带信息：url 整值覆盖；header/data/res 局部合并；method 和公共结果字段不可覆盖。 */
    logExtra?: Record<string, unknown>;

    /**
     * 请求前的数据转换, 可用于加密 header、data 或重写 url；日志 data 保存转换前快照。
     * 使用方法签名，使具体 RequestConfig<D> 可以传入默认 RequestConfig 的二次封装
     */
    transformRequest?(
      ctx: TransformRequestContext<D>,
    ): TransformRequestResult<D> | Promise<TransformRequestResult<D>>;

    /**
     * 流式数据接收事件回调 (已完成基础流式解析,返回消息对象)
     * @example
     * function onMessage(msg: SSEMessage) {
     *   console.log(msg);
     *   if(msg.type === 'DONE') { } // 流式传输结束
     *   if(msg.type === 'thinking') { } // 思考中
     *   if(msg.type === 'xx') { } // 各种消息类型
     * }
     */
    onMessage?: MessageCallback;
  };

/** 流式控制能力。 */
export type SseRequestTask = SseTaskControl;

/** 请求任务对象，支持取消请求和流式控制。 */
export type RequestTask = {
  /** 取消请求 */
  abort: () => void;
} & SseRequestTask;

/** 日志请求 */
type RequestLogConfig = {
  url?: string;
  data?: unknown;
  header?: unknown;
  method?: RequestMethod;
  logExtra?: Record<string, unknown>;
  enableChunked?: boolean;
  resKey?: RequestConfigBase['resKey'];
};

/** 请求缓存 */
const requestCache = new Map<
  string,
  {
    res: unknown;
    expire: number;
    header?: Record<string, unknown>;
  }
>();

/**
 * 基础请求 (返回 Promise 和 Task 对象)
 * 统一返回 Promise<T>，默认 T = unknown。流式消息通过 onMessage 交付，正常结束值为 undefined，不读取 Promise 结果。
 * 基于 fetch API 封装，支持流式请求
 * @param config 请求配置
 * @example
 * // 在入口文件完成配置 (确保请求失败有toast提示,登录过期能够触发重新登录,log有日志输出)
 * setBaseToolsConfig({
 * toast: ({ msg, status }) => (status === 'fail' ? message.error(msg) : message.success(msg)),
 * showLoading: ({ title }) => message.loading(title || '加载中...'),
 * hideLoading: () => message.destroy(),
 * toLogin: () => reLogin(),
 * log(level, data) {
 *   if (data.name === 'request') {
 *     sendLog('request', data); // 请求日志
 *   } else if (level === 'error') {
 *     sendLog('error', data); // 错误日志
 *   } else {
 *     sendLog('action', data); // 操作日志
 *   }
 * },
 * });
 *
 * // 封装项目的基础请求
 * export function requestApi<T>(config: RequestConfig) {
 *    return request<T>({
 *      header: { token: 'xx', version: 'xx', tid: 'xx' }, // 会自动过滤空值
 *      // transformRequest: ({ header, data }) => ({ header, data }), // 请求前转换, 如加密请求头和请求参数 (可选)
 *      // transformResponse: (res) => res, // 响应数据的转换, 如解密操作 (可选)
 *      resKey: 'data',
 *      msgKey: 'message',
 *      codeKey: 'status',
 *      successCode: [1],
 *      reloginCode: [-10],
 *      ...config,
 *      url: `${HOST}${config.url}`,
 *    });
 * }
 *
 * // 1. 基于上面 requestApi 的普通接口
 * export function apiGoodList(data: { page: number, size: number }) {
 *   return requestApi<GoodItem[]>({ url: '/goods/list', data, resKey: 'data.list' });
 * }
 *
 * const goodList = await apiGoodList({ page:1, size:10 });
 *
 * // 2. 参数泛型的写法
 * export function apiGoodList(config: RequestConfig<{ page: number, size: number }>) {
 *   return requestApi<GoodItem[]>({ url: '/goods/list', resKey: 'data.list', ...config });
 * }
 *
 * const goodList = await apiGoodList({ data: { page:1, size:10 } });
 *
 * // 3. 基于上面 requestApi 的流式接口
 * export function apiChatStream(config: RequestConfig) {
 *   return requestApi({
 *     ...config,
 *     url: '/sse/chatStream',
 *     resKey: false,
 *     showLoading: false,
 *     enableChunked: true, // 开启分块传输
 *   });
 * }
 *
 * // 初始化请求对象
 * let chatTask: RequestTask;
 * const onTaskReady = (task: RequestTask) => {
 *    chatTask = task;
 * }
 *
 * // 流式监听
 * const onMessage = (msg: SSEMessage) => {
 *   console.log(msg);
 *   if(msg.type === 'DONE') { } // 流式传输结束
 *   if(msg.type === 'thinking') { } // 思考中
 *   if(msg.type === 'xx') { } // 各种消息类型
 * }
 *
 * // 流式发起
 * const data = { content: '你好', chatId: 123 };
 * apiChatStream({ data, onTaskReady, onMessage });
 *
 * // 流式取消 (在组件销毁或页面关闭时调用)
 * chatTask?.abort();
 */
export function request<T = unknown, D extends RequestData = RequestData>(
  config: RequestConfigBase<D>,
): Promise<T> {
  if (config.enableChunked && config.reconnect) {
    const app = getBaseToolsConfig();
    return requestReconnectingSse<T>(config, {
      async prepare(originalData) {
        const method = config.method || 'GET';
        let data = isPlainObject(originalData) ? filterRequestData(originalData) : originalData;
        let header = filterRequestHeader(config.header);
        let url = config.url;
        const result = await config.transformRequest?.({ url, method, header: { ...header }, data: data as D });
        if (result?.url !== undefined) url = result.url;
        if (result?.header !== undefined) header = filterRequestHeader(result.header);
        if (result?.data !== undefined) data = isPlainObject(result.data) ? filterRequestData(result.data) : result.data;
        return { url, method, data, header };
      },
      transport: createSseFetchTransport(config.fetchOptions),
      onTaskReady: (task) => config.onTaskReady?.(task),
      responseFailure: (body, status, header, attempt) =>
        getSseResponseFailure(body, status, config, header, attempt),
      log: app.log,
      showLoading: () => app.showLoading?.(typeof config.showLoading === 'string' ? { title: config.showLoading } : {}),
      hideLoading: () => app.hideLoading?.(),
      toast: (msg) => app.toast?.({ status: 'fail', msg }),
      toLogin: () => app.toLogin?.(),
    });
  }
  const {
    url,
    data,
    header,
    method = 'GET',
    resKey,
    msgKey,
    codeKey,
    successKey,
    successCode,
    reloginCode,
    showLoading = true,
    toastError = true,
    enableChunked,
    cacheTime,
    cacheIgnoreHeaders,
    transformRequest,
    transformResponse,
    shouldRetry,
    maxRetries,
    responseType = 'json',
    timeout = 60000,
    fetchOptions,
    onTaskReady,
    onMessage,
  } = config;
  const controller = new AbortController();
  const attempts = createRequestAttempts(data, enableChunked ? 0 : maxRetries);
  const sseTask: SseTask = { parser: undefined };
  const task: RequestTask = {
    complete: () => {},
    fail: () => {},
    abort: () => {
      sseTask.parser = null;
      controller.abort();
    },
  };

  return new Promise<T>((resolve, reject) => {
    const appConfig = getBaseToolsConfig();
    const captureLog = !!appConfig.log;
    let logConfig: RequestLogConfig = config;
    let httpTimer: Timer | undefined;
    let httpStatus: number | undefined;
    let responseHeader: Record<string, unknown> | undefined;
    let failureStage: RequestFailureStage = 'prepare';
    let failureCode: RequestFailureCode = 'request_prepare_failed';
    let businessCode: unknown;
    let responseBody: unknown;
    let hasResponseBody = false;
    let fromCache = false;
    let logged = false;
    let loading = false;
    let streamReady = false;
    let isTimeout = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const finish = (info: Omit<RequestLogOptions, 'config'>) => {
      if (logged) return;
      logged = true;
      if (timeoutId) clearTimeout(timeoutId);
      logRequestInfo({
        config: logConfig,
        attemptCount: enableChunked ? undefined : attempts.count,
        httpTimer,
        httpStatus,
        responseHeader,
        businessCode,
        fromCache,
        ...info,
      });
    };
    const stopStream = (info: Omit<RequestLogOptions, 'config'>) => {
      if (!enableChunked || !streamReady || logged || controller.signal.aborted) return;
      httpTimer?.end();
      // 先确定终态，再关闭传输；底层 AbortError 不得推翻已确认的业务结果。
      finish(info);
      // 流式请求只等待完成，不提供业务结果；T 由调用方声明。
      if (info.success) resolve(undefined as T);
      else reject('e' in info ? info.e : info.res);
      sseTask.parser = null;
      controller.abort();
      if (showLoading) runRequestEffect(() => appConfig.hideLoading?.());
    };
    task.complete = () =>
      stopStream({ status: 'success', success: true, closeReason: 'caller_completed' });
    task.fail = (e, code) =>
      stopStream({
        status: 'fail',
        success: false,
        closeReason: 'business_error',
        failureStage: 'business',
        failureCode: 'business_failed',
        businessCode: code,
        ...(e !== undefined ? { e } : {}),
      });
    if (enableChunked || onMessage)
      sseTask.parser = createSseParser(
        enableChunked ? appConfig.log : undefined,
        config.logExtra,
        onMessage,
        () => !logged && !controller.signal.aborted,
      );
    sseTask.onResponseError = (e) =>
      stopStream({
        status: 'fail',
        success: false,
        e,
        closeReason: 'response_handler_error',
        failureStage: 'response',
        failureCode: 'response_parse_failed',
      });

    if (!enableChunked) {
      task.abort = () => {
        if (logged || isTimeout) return;
        controller.abort();
        const e = new DOMException('Request aborted', 'AbortError');
        finish({ status: 'fail', success: false, e, failureStage: 'network', failureCode: 'aborted' });
        reject(e);
        if (loading) runRequestEffect(() => appConfig.hideLoading?.());
      };
    }

    const execute = async () => {
      const executeAttempt = async () => {
        failureStage = 'prepare';
        failureCode = 'request_prepare_failed';
        responseHeader = undefined;
        httpStatus = undefined;
        hasResponseBody = false;
        responseBody = undefined;
        const input = attempts.prepare();
        let fillData = isPlainObject(input) ? filterRequestData(input) : input;
        let fillHeader = filterRequestHeader(header);
        let fillUrl = url;
        if (transformRequest) {
          const transformed =
            (await transformRequest({
              url: fillUrl,
              method,
              header: { ...fillHeader },
              data: fillData as D,
            })) || {};
          if (logged) return;
          if (transformed.url !== undefined) fillUrl = transformed.url;
          if (transformed.header !== undefined)
            fillHeader = filterRequestHeader(transformed.header);
          if (transformed.data !== undefined)
            fillData = isPlainObject(transformed.data)
              ? filterRequestData(transformed.data as Record<string, any>)
              : transformed.data;
        }
        if (enableChunked && !Object.keys(fillHeader).some((key) => key.toLowerCase() === 'accept'))
          fillHeader.Accept = 'text/event-stream';
        const fetchRequest = createFetchRequest({
          url: fillUrl,
          method,
          data: fillData,
          header: fillHeader,
        });
        fillUrl = fetchRequest.url;
        fillHeader = fetchRequest.headers;
        logConfig = { ...logConfig, header: fillHeader, url: fillUrl, method };

        // 检查转换后的实际请求体，普通对象也可能被转换为含文件的 FormData。
        const cacheableBody =
          fetchRequest.body === undefined || fetchRequest.body === null ||
          typeof fetchRequest.body === 'string' || fetchRequest.body instanceof URLSearchParams;
        const isCache = !enableChunked && cacheTime && cacheTime > 0 && cacheableBody;
        const cacheKey = isCache
          ? JSON.stringify({
              url: fillUrl,
              method,
              header: getCacheHeaders(fillHeader, cacheIgnoreHeaders),
              data: fillData instanceof URLSearchParams ? fillData.toString() : fillData,
              bodyType: fetchRequest.body instanceof URLSearchParams ? 'URLSearchParams' : undefined,
              fetchOptions,
              responseType,
            })
          : '';
        const completeResponse = (response: unknown, binaryHeader = responseHeader) => {
          failureStage = 'response';
          failureCode = 'response_result_failed';
          const binary =
            responseType === 'arraybuffer'
              ? resolveArrayBufferResponse(response, config, binaryHeader, httpStatus)
              : undefined;
          const res = binary ? binary.res : response;
          responseBody = res;
          businessCode = binary ? binary.businessCode : getResponseValue(res, codeKey);
          const scode = successKey ? getResponseValue(res, successKey) : businessCode;
          const msg = binary ? binary.msg : String(getResponseValue(res, msgKey) ?? '');
          const isSuccess = binary
            ? binary.success
            : successCode.includes(scode as string | number);
          const isRelogin = binary
            ? binary.isRelogin
            : reloginCode.includes(businessCode as string | number);
          // 结果提取可能抛错，必须在记成功日志前完成；二进制不按 resKey 拆解。
          const result = isSuccess
            ? ((binary ? res : getResponseResult(res, resKey)) as T)
            : undefined;
          if (isSuccess && isCache && !fromCache)
            requestCache.set(cacheKey, {
              res,
              expire: Date.now() + cacheTime,
              ...(binary ? { header: binaryHeader } : {}),
            });
          finish({
            status: binary?.httpFailed ? 'fail' : 'success',
            success: isSuccess,
            res,
            ...(binary?.error ? { e: binary.error } : {}),
            ...(!isSuccess && {
              failureStage: binary?.httpFailed ? ('http' as const) : ('business' as const),
              failureCode: binary?.httpFailed
                ? ('http_failed' as const)
                : isRelogin
                  ? ('login_required' as const)
                  : ('business_failed' as const),
            }),
          });
          if (loading) runRequestEffect(() => appConfig.hideLoading?.());
          if (isSuccess) resolve(result as T);
          else {
            reject(binary?.error || res);
            if (isRelogin) runRequestEffect(() => appConfig.toLogin?.());
            else if (toastError && msg)
              runRequestEffect(() => appConfig.toast?.({ status: 'fail', msg }));
          }
        };
        if (isCache && !attempts.count) {
          const cached = checkCache(cacheKey);
          if (cached) {
            const { res } = cached;
            fromCache = true;
            responseBody = res;
            hasResponseBody = true;
            completeResponse(res, cached.header);
            return;
          }
        }

        if (showLoading && !loading) {
          loading = true;
          runRequestEffect(() =>
            appConfig.showLoading?.(typeof showLoading === 'string' ? { title: showLoading } : {}),
          );
        }
        // 显式传 0 禁用本库的超时定时器。
        if (timeout !== 0) {
          timeoutId = setTimeout(() => {
            isTimeout = true;
            controller.abort();
          }, timeout);
        }
        const requestInit: RequestInit = {
          ...fetchOptions,
          method,
          headers: fillHeader,
          body: fetchRequest.body,
          signal: controller.signal,
        };
        failureStage = 'network';
        failureCode = 'network_failed';
        httpTimer = attempts.start(captureLog);
        const response = await fetch(fillUrl, requestInit);
        if (logged) return;
        httpStatus = response.status;
        if (captureLog || enableChunked || responseType === 'arraybuffer' || transformResponse || shouldRetry) {
          responseHeader = {};
          response.headers.forEach((value, key) => {
            responseHeader![key] = value;
          });
        }

        if (enableChunked) {
          if (!response.ok || !isSseResponseHeader(responseHeader)) {
            const body = await response.text();
            httpTimer?.end();
            const { info, relogin, msg } = getSseResponseFailure(body, httpStatus, config, responseHeader);
            finish(info);
            reject('e' in info ? info.e : info.res);
            if (showLoading) runRequestEffect(() => appConfig.hideLoading?.());
            if (relogin) runRequestEffect(() => appConfig.toLogin?.());
            else if (toastError && msg)
              runRequestEffect(() => appConfig.toast?.({ status: 'fail', msg }));
            return;
          }
          streamReady = true;
          if (showLoading) runRequestEffect(() => appConfig.hideLoading?.());
          await handleFetchStreamResponse(response, sseTask, () => {
            httpTimer?.end();
            clearTimeout(timeoutId);
          });
          httpTimer?.end();
          finish({ status: 'success', success: true });
          resolve(undefined as T);
          return;
        }

        // 正文只读一次；读完立即停表，JSON 解析、解密和业务判断不计入传输。
        const { data: resData, httpError } = await parseFetchResponse(response, responseType, () => {
          httpTimer?.end();
          clearTimeout(timeoutId);
        });
        if (logged) return;
        responseBody = resData;
        hasResponseBody = true;
        const context = attempts.context(responseHeader, response.status);
        const checkRetry = context.canRetry && shouldRetry;
        // 旧调用不转换非 JSON 的 HTTP 错误。启用重试时才让钩子读取这类正文。
        if (!httpError || checkRetry) {
          failureStage = 'response';
          failureCode = 'response_transform_failed';
          const res = transformResponse ? await transformResponse(resData, context) : resData;
          if (logged) return;
          responseBody = res;
          if (checkRetry) {
            failureCode = 'response_retry_failed';
            const retry = await checkRetry(res, context);
            if (logged) return;
            if (retry === true) return true;
          }
        }
        if (httpError) {
          responseBody = resData;
          failureStage = 'http';
          failureCode = 'http_failed';
          throw httpError;
        }
        completeResponse(responseBody);
      };
      try {
        if (captureLog)
          runRequestEffect(() => {
            logConfig = { ...config, data: createLogSnapshot(data) };
          });
        onTaskReady?.(task);
        while (!logged) {
          if (!(await executeAttempt())) break;
        }
      } catch (e) {
        if (logged) return;
        httpTimer?.end();
        const isAbortError = e instanceof Error && e.name === 'AbortError';
        const error = isAbortError && isTimeout ? new Error('Request Timeout', { cause: e }) : e;
        finish({
          status: 'fail',
          success: false,
          e: error,
          failureStage,
          ...(hasResponseBody ? { res: responseBody } : {}),
          failureCode:
            failureStage === 'network' && isAbortError
              ? isTimeout
                ? 'timeout'
                : 'aborted'
              : failureCode,
        });
        reject(error);
        if (loading) runRequestEffect(() => appConfig.hideLoading?.());
        if (toastError && (!isAbortError || isTimeout))
          runRequestEffect(() =>
            appConfig.toast?.({
              status: 'fail',
              msg: isTimeout
                ? '请求超时'
                : `请求失败: ${e instanceof Error ? e.message : JSON.stringify(e)}`,
            }),
          );
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
      }
    };
    // 包含请求准备阶段，不能只捕获 fetch 后的异常。
    execute();
  });
}

function logRequestInfo(options: RequestLogOptions) {
  writeRequestLog(getBaseToolsConfig().log, options);
}

/**
 * 检查缓存
 */
function checkCache(cacheKey: string) {
  const cached = requestCache.get(cacheKey);
  if (!cached) return null;
  if (cached.expire <= Date.now()) {
    requestCache.delete(cacheKey);
    return null;
  }
  return cached;
}
