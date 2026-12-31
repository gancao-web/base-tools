import { isPlainObject } from 'es-toolkit';
import { startTimer, type Timer } from '../../ts/time';
import { createRequestAttempts, notifyResponse } from '../../shared/network/requestRetry';
import { createRequestCache, type CacheKeyData } from '../../shared/network/requestCache';
import { createLogSnapshot } from '../../shared/network/logSnapshot';
import { resolveArrayBufferResponse } from '../../shared/network/arrayBufferResponse';
import { getBaseToolsConfig } from '../config';
import { toLogin } from '../router';
import { getPlatformUni } from '../system';
import { toast } from '../ui';
import { type SSEParser, type MessageCallback } from '../../ts/buffer/SSEParser';
import {
  createSseParser,
  getSseResponseFailure,
  isSseResponseHeader,
  type SseTaskControl,
} from '../../shared/network/sse';
import PolyfillTextDecoder from '../../ts/buffer/PolyfillTextDecoder';
import {
  getResponseResult,
  getResponseValue,
  type ApiResponseConfig,
  type RequestResponseOptions,
} from '../../shared/network/response';
import {
  createFetchRequest,
  filterRequestData,
  filterRequestHeader,
  handleFetchStreamResponse,
  type SseTask,
} from '../../shared/network/fetch';
import {
  runRequestEffect,
  writeRequestLog,
  type RequestFailureCode,
  type RequestLogOptions,
} from '../../shared/network/requestLog';
import { requestReconnectingSse } from '../../shared/network/sseReconnect';
import { createSseFetchTransport } from '../../shared/network/sseFetchTransport';
import { createUniSseTransport } from './sseTransport';
import type { ApiTaskConfig } from '../../shared/network/action';
import type { SseReconnectConfig } from '../../shared/network/sseReconnectTypes';

/** 请求参数 */
export type RequestData = UniApp.RequestOptions['data'];

/** 请求前转换上下文 */
export type TransformRequestContext<D extends RequestData = RequestData> = {
  url: string;
  method?: string;
  header: Record<string, string | number | boolean>;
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

type UniRequestOptions = Omit<
  UniApp.RequestOptions,
  'success' | 'fail' | 'complete' | 'data' | 'enableChunked'
>;
type RequestResponseConfig = UniRequestOptions &
  ApiResponseConfig &
  RequestResponseOptions<UniApp.RequestSuccessCallbackResult['data']>;

/**
 * 自定义请求的配置 (接口字段参数必填)
 * timeout 为 0 时禁用本库的超时定时器；使用 uni.request 时仍受宿主平台的超时限制。
 */
export type RequestConfigBase<D extends RequestData = RequestData> = RequestResponseConfig &
  SseReconnectConfig &
  ApiTaskConfig<RequestTask> & {
    /** 请求参数 */
    data?: D;

    /**
     * JSON 响应的内存缓存时间（毫秒），默认 0 不缓存，仅缓存业务成功的响应。
     * 默认按转换前的 url、method 和 data 复用，不区分用户或租户，仅适用于公共数据。
     * 转换前的二进制或 multipart 请求跳过缓存，转换后的请求体类型不影响缓存。
     */
    cacheTime?: number;

    /** 开启缓存时，在 transformRequest 前生成完整缓存键。返回 false 跳过本次缓存读写。 */
    getCacheKey?(ctx: TransformRequestContext<CacheKeyData<D>>): string | false;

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

/** 请求任务对象，保留原生能力并扩展流式控制。 */
export type RequestTask = UniApp.RequestTask & SseRequestTask;

/** 日志请求 */
type RequestLogConfig = {
  url?: string;
  data?: unknown;
  header?: unknown;
  method?: string;
  logExtra?: Record<string, unknown>;
  enableChunked?: boolean;
};

const prepareCache = createRequestCache();

/**
 * 基础请求 (返回promise和task对象)
 * 统一返回 Promise<T>，默认 T = unknown。流式消息通过 onMessage 交付，正常结束值为 undefined，不读取 Promise 结果。
 * - 需在入口文件初始化应用配置 setBaseToolsConfig({ pathLogin, log })
 * @param config 请求配置
 * @example
 * // 封装项目的基础请求
 * export function requestApi<T>(config: RequestConfig) {
 *    return request<T>({
 *      header: { token: 'xx', version: 'xx', tid: 'xx' },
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
 * // 2. 支持参数泛型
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
    const native = getPlatformUni() === 'web' ? undefined : createUniSseTransport(config);
    const headerListeners = new Set<Parameters<UniApp.RequestTask['onHeadersReceived']>[0]>();
    const taskMethods = native?.taskMethods || {
      onHeadersReceived(callback: Parameters<UniApp.RequestTask['onHeadersReceived']>[0]) {
        headerListeners.add(callback);
      },
      offHeadersReceived(callback: Parameters<UniApp.RequestTask['offHeadersReceived']>[0]) {
        headerListeners.delete(callback);
      },
    };
    return requestReconnectingSse<T>(config, {
      async prepare(originalData) {
        const method = config.method || 'GET';
        let data = isPlainObject(originalData)
          ? filterRequestData(originalData as Record<string, unknown>)
          : originalData;
        let header = filterRequestHeader(config.header);
        let url = config.url;
        const result = await config.transformRequest?.({
          url,
          method,
          header: { ...header },
          data: data as D,
        });
        if (result?.url !== undefined) url = result.url;
        if (result?.header !== undefined) header = filterRequestHeader(result.header);
        if (result?.data !== undefined)
          data = isPlainObject(result.data)
            ? filterRequestData(result.data as Record<string, unknown>)
            : result.data;
        return { url, method, data, header };
      },
      transport:
        native?.transport ||
        createSseFetchTransport({
          credentials: config.withCredentials ? 'include' : 'same-origin',
        }),
      onTaskReady: (task) => config.onTaskReady?.(Object.assign(task, taskMethods) as RequestTask),
      onResponseHeaders: native
        ? undefined
        : (header, statusCode) => {
            for (const callback of headerListeners)
              runRequestEffect(() => callback({ header, statusCode }));
          },
      responseFailure: (body, status, header, attempt) =>
        getSseResponseFailure(body, status, config, header, attempt),
      log: app.log,
      showLoading: () =>
        uni.showLoading(
          typeof config.showLoading === 'string' ? { title: config.showLoading } : {},
        ),
      hideLoading: () => uni.hideLoading(),
      toast: (msg) => toast(msg),
      toLogin: () => toLogin(),
    });
  }
  return new Promise<T>((resolve, reject) => {
    const {
      url,
      data,
      header,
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
      getCacheKey,
      transformRequest,
      transformResponse,
      onResponse,
      shouldRetry,
      maxRetries,
      onTaskReady,
      onMessage,
      logExtra: _logExtra,
      ...nativeConfig
    } = config;
    let logConfig: RequestLogConfig = config;
    let cache: ReturnType<typeof prepareCache>;
    let httpTimer: Timer | undefined;
    let previousTimer: Timer | undefined;
    let httpStatus: number | undefined;
    let responseHeader: Record<string, unknown> | undefined;
    let businessCode: unknown;
    let finalized = false;
    let loading = false;
    const attempts = createRequestAttempts(data, enableChunked ? 0 : maxRetries);
    let activeTask: UniApp.RequestTask | undefined;
    const retryHeaderListeners = new Set<Parameters<UniApp.RequestTask['onHeadersReceived']>[0]>();
    const captureLog = !!getBaseToolsConfig().log;
    let streamAborted = false;
    let streamParser: SSEParser | undefined;
    let streamTimeoutId: ReturnType<typeof setTimeout> | undefined;
    // 统一结束请求；状态与是否输出日志无关，日志异常不得阻止 Promise 完成。
    const finish = (info: Omit<RequestLogOptions, 'config'>, result?: T) => {
      if (finalized) return;
      finalized = true;
      clearTimeout(streamTimeoutId);
      // 流式请求只等待完成，不提供业务结果；T 由调用方声明。
      if (info.success) resolve((enableChunked ? undefined : result) as T);
      else reject('e' in info ? info.e : info.res);
      runRequestEffect(() =>
        logRequestInfo({
          config: logConfig,
          attemptCount: enableChunked ? undefined : attempts.count,
          httpTimer,
          httpStatus,
          responseHeader,
          businessCode,
          ...info,
        }),
      );
    };
    const executeAttempt = async () => {
      httpStatus = undefined;
      responseHeader = undefined;
      if (!attempts.count && captureLog)
        runRequestEffect(() => {
          logConfig = { ...config, data: createLogSnapshot(data) };
        });
      const input = attempts.prepare();
      let fillData = isPlainObject(input) ? filterRequestData(input as Record<string, any>) : input;
      let fillHeader = filterRequestHeader(header);
      let fillUrl = url;
      const isArrayBuffer = nativeConfig.responseType === 'arraybuffer';
      const isJson = !isArrayBuffer && (nativeConfig.dataType ?? 'json') === 'json';
      if (!attempts.count && !enableChunked && isJson && cacheTime) {
        cache = prepareCache(
          { url, method: config.method || 'GET', header: { ...fillHeader }, data: fillData as D },
          cacheTime,
          getCacheKey,
        );
      }
      const completeResponse = (response: unknown, fromCache = false) => {
        const binary = isArrayBuffer
          ? resolveArrayBufferResponse(response, config, responseHeader, httpStatus)
          : undefined;
        const res = binary ? binary.res : response;
        businessCode = binary ? binary.businessCode : getResponseValue(res, codeKey);
        const scode = successKey ? getResponseValue(res, successKey) : businessCode;
        const msg = binary ? binary.msg : String(getResponseValue(res, msgKey) ?? '');
        const isSuccess = binary ? binary.success : successCode.includes(scode as string | number);
        const isRelogin = binary
          ? binary.isRelogin
          : reloginCode.includes(businessCode as string | number);
        const result = isSuccess
          ? ((binary ? res : getResponseResult(res, resKey)) as T)
          : undefined;
        if (isSuccess) cache?.save?.(res);
        finish(
          {
            status: binary?.httpFailed ? 'fail' : 'success',
            success: isSuccess,
            res,
            ...(fromCache ? { fromCache: true } : {}),
            ...(binary?.error ? { e: binary.error } : {}),
            ...(!isSuccess && {
              failureStage: binary?.httpFailed ? ('http' as const) : ('business' as const),
              failureCode: binary?.httpFailed
                ? ('http_failed' as const)
                : isRelogin
                  ? ('login_required' as const)
                  : ('business_failed' as const),
            }),
          },
          result,
        );
        if (showLoading && !fromCache) runRequestEffect(() => uni.hideLoading());
        if (!isSuccess) {
          if (isRelogin) runRequestEffect(() => toLogin());
          else if (toastError && (msg || !binary)) runRequestEffect(() => toast(msg, 2000));
        }
      };
      if (cache?.cached) {
        logConfig = { ...logConfig, method: config.method || 'GET' };
        try {
          completeResponse(cache.cached.res, true);
        } catch (e) {
          finish({
            status: 'fail',
            success: false,
            fromCache: true,
            e,
            failureStage: 'response',
            failureCode: 'response_result_failed',
          });
        }
        return;
      }
      if (transformRequest) {
        const transformed =
          (await transformRequest({
            url: fillUrl,
            method: config.method,
            header: { ...fillHeader },
            data: fillData as D,
          })) || {};
        if (finalized) return;
        if (transformed.url !== undefined) fillUrl = transformed.url;
        if (transformed.header !== undefined) fillHeader = filterRequestHeader(transformed.header);
        if (transformed.data !== undefined)
          fillData = isPlainObject(transformed.data)
            ? filterRequestData(transformed.data as Record<string, any>)
            : transformed.data;
      }
      if (enableChunked && !Object.keys(fillHeader).some((key) => key.toLowerCase() === 'accept'))
        fillHeader.Accept = 'text/event-stream';
      logConfig = {
        ...logConfig,
        url: fillUrl,
        header: fillHeader,
        method: config.method || 'GET',
      };
      if (showLoading && !loading) {
        loading = true;
        runRequestEffect(() =>
          uni.showLoading(typeof showLoading === 'string' ? { title: showLoading } : {}),
        );
      }

      // uni.request 在 H5 端基于 XHR，无法读取响应流；仅 H5 流式请求改用 Fetch。
      if (enableChunked && getPlatformUni() === 'web') {
        const controller = new AbortController();
        let streamReady = false;
        const stopStream = (info: Omit<RequestLogOptions, 'config'>) => {
          if (!streamReady || finalized || controller.signal.aborted) return;
          httpTimer?.end();
          finish(info);
          clearTimeout(timeoutId);
          sseTask.parser = null;
          controller.abort();
          if (showLoading) runRequestEffect(() => uni.hideLoading());
        };
        const sseTask: SseTask = {
          onResponseError: (e) =>
            stopStream({
              status: 'fail',
              success: false,
              e,
              closeReason: 'response_handler_error',
              failureStage: 'response',
              failureCode: 'response_parse_failed',
            }),
          parser: createSseParser(
            getBaseToolsConfig().log,
            config.logExtra,
            onMessage,
            () => !finalized && !controller.signal.aborted,
          ),
        };
        const headerListeners = new Set<(result: any) => void>();
        const task: RequestTask = {
          complete: () =>
            stopStream({ status: 'success', success: true, closeReason: 'caller_completed' }),
          fail: (e, code) =>
            stopStream({
              status: 'fail',
              success: false,
              closeReason: 'business_error',
              failureStage: 'business',
              failureCode: 'business_failed',
              businessCode: code,
              ...(e !== undefined ? { e } : {}),
            }),
          abort() {
            sseTask.parser = null;
            controller.abort();
          },
          onHeadersReceived(callback) {
            headerListeners.add(callback);
          },
          offHeadersReceived(callback) {
            headerListeners.delete(callback);
          },
        };

        onTaskReady?.(task);

        let isTimeout = false;
        // 显式传 0 禁用本库的超时定时器，避免零延时取消请求。
        const timeout = config.timeout ?? 60000;
        const timeoutId =
          timeout === 0
            ? undefined
            : setTimeout(() => {
                isTimeout = true;
                task.abort();
              }, timeout);

        try {
          const {
            url: streamUrl,
            body,
            headers,
          } = createFetchRequest({
            url: fillUrl,
            method: config.method,
            data: fillData,
            header: fillHeader,
          });
          logConfig = { ...logConfig, url: streamUrl, header: headers };
          if (captureLog) httpTimer = startTimer();
          const response = await fetch(streamUrl, {
            method: config.method || 'GET',
            headers,
            body,
            signal: controller.signal,
            credentials: config.withCredentials ? 'include' : 'same-origin',
          });

          httpStatus = response.status;
          responseHeader = {};
          response.headers.forEach((value, key) => {
            responseHeader![key] = value;
          });
          streamReady = response.ok && isSseResponseHeader(responseHeader);
          headerListeners.forEach((callback) =>
            runRequestEffect(() =>
              callback({ header: responseHeader, statusCode: response.status }),
            ),
          );
          if (finalized) return;

          if (!response.ok || !isSseResponseHeader(responseHeader)) {
            const text = await response.text();
            httpTimer?.end();
            const { info, relogin, msg } = getSseResponseFailure(
              text,
              httpStatus,
              config,
              responseHeader,
            );
            finish(info);
            if (showLoading) runRequestEffect(() => uni.hideLoading());
            if (relogin) runRequestEffect(() => toLogin());
            else if (toastError && msg) runRequestEffect(() => toast(msg));
            return;
          }
          streamReady = true;
          await handleFetchStreamResponse(response, sseTask, () => {
            httpTimer?.end();
            clearTimeout(timeoutId);
          });
          httpTimer?.end();

          if (showLoading) runRequestEffect(() => uni.hideLoading());
          finish({ status: 'success', success: true });
        } catch (e) {
          if (finalized) return;
          httpTimer?.end();
          if (showLoading) runRequestEffect(() => uni.hideLoading());

          const isAbortError = e instanceof Error && e.name === 'AbortError';
          const error = isAbortError && isTimeout ? new Error('Request Timeout', { cause: e }) : e;

          if (toastError && (!isAbortError || isTimeout)) {
            runRequestEffect(() =>
              toast(
                isTimeout
                  ? '请求超时'
                  : `请求失败: ${e instanceof Error ? e.message : JSON.stringify(e)}`,
              ),
            );
          }
          finish({
            status: 'fail',
            success: false,
            e: error,
            failureStage: 'network',
            failureCode: isAbortError ? (isTimeout ? 'timeout' : 'aborted') : 'network_failed',
          });
        } finally {
          clearTimeout(timeoutId);
          headerListeners.clear();
        }
        return;
      }

      let nativeTask: UniApp.RequestTask | undefined;
      let transportEnded = false;
      let streamReady = false;
      let nonStreamBody = '';
      const errorDecoder = new PolyfillTextDecoder();
      const rejectedStream = () =>
        (httpStatus !== undefined && (httpStatus < 200 || httpStatus >= 300)) ||
        !isSseResponseHeader(responseHeader);
      const stopStream = (info: Omit<RequestLogOptions, 'config'>) => {
        if (!enableChunked || !streamReady || finalized || streamAborted) return;
        httpTimer?.end();
        finish(info);
        // 先封存业务终态，宿主取消通知和迟到消息不再改变结果。
        runRequestEffect(() => nativeTask?.abort());
        if (showLoading) runRequestEffect(() => uni.hideLoading());
      };
      const responseFailed = (e: unknown) =>
        stopStream({
          status: 'fail',
          success: false,
          e,
          closeReason: 'response_handler_error',
          failureStage: 'response',
          failureCode: 'response_parse_failed',
        });
      previousTimer = httpTimer;
      httpTimer = attempts.start(captureLog);
      const task = uni.request({
        ...nativeConfig,
        // 原生流式请求默认接收二进制响应；显式配置仍优先，普通请求保持宿主默认值。
        ...(enableChunked ? { responseType: nativeConfig.responseType ?? 'arraybuffer' } : {}),
        enableChunked,
        url: fillUrl,
        data: fillData,
        header: fillHeader,
        success: async (xhr) => {
          if (finalized || transportEnded) return;
          transportEnded = true;
          activeTask = undefined;
          httpTimer?.end();
          clearTimeout(streamTimeoutId);
          httpStatus = xhr.statusCode;
          if (captureLog || enableChunked || isArrayBuffer || transformResponse || onResponse || shouldRetry)
            responseHeader = { ...responseHeader, ...xhr.header };
          if (enableChunked && rejectedStream()) {
            // 分块请求结束时，宿主可能仅返回空缓冲区占位，正文仍需使用已收集的分块。
            const hasBody = xhr.data instanceof ArrayBuffer ? xhr.data.byteLength > 0 : !!xhr.data;
            const body = hasBody ? xhr.data : nonStreamBody + errorDecoder.decode();
            const { info, relogin, msg } = getSseResponseFailure(
              body,
              httpStatus,
              config,
              responseHeader,
            );
            finish(info);
            if (showLoading) runRequestEffect(() => uni.hideLoading());
            if (relogin) runRequestEffect(() => toLogin());
            else if (toastError && msg) runRequestEffect(() => toast(msg));
            return;
          }
          // 先分发尾消息，再结束；尾消息回调也可能同步取消本次连接。
          if (enableChunked && !streamAborted) {
            try {
              streamParser?.flush();
            } catch (e) {
              responseFailed(e);
              return;
            }
          }
          if (finalized) return;
          if (streamAborted) {
            finish({
              status: 'fail',
              success: false,
              failureStage: 'network',
              failureCode: 'aborted',
            });
            if (showLoading) runRequestEffect(() => uni.hideLoading());
            return;
          }
          if (enableChunked) {
            // 消息已由解析器交付，宿主结束占位数据不再进入普通响应解密链。
            finish({ status: 'success', success: true });
            if (showLoading) runRequestEffect(() => uni.hideLoading());
            return;
          }
          // 转换失败时保留宿主返回的正文；成功后再替换为转换结果。
          let res = xhr.data;
          let failureCode: RequestFailureCode = 'response_transform_failed';
          try {
            const context = attempts.context(responseHeader, xhr.statusCode);
            let dataForObserver: unknown;
            let retry = false;
            try {
              res = transformResponse ? await transformResponse(xhr.data, context) : xhr.data;
              if (finalized) return;
              dataForObserver = res;
              if (context.canRetry && shouldRetry) {
                failureCode = 'response_retry_failed';
                retry = (await shouldRetry(res, context)) === true;
              }
            } finally {
              if (!finalized && !retry) notifyResponse(onResponse, context, dataForObserver);
            }
            if (finalized) return;
            if (retry) {
              // 原生传输已结束，下一次从原始参数开始，沿用同一个任务和 Promise。
              previousTimer = httpTimer;
              executeAttempt().catch(prepareFailed);
              return;
            }
            failureCode = 'response_result_failed';
            completeResponse(res);
          } catch (e) {
            // 原生回调中的同步异常和异步拒绝都在这里结束。
            if (finalized) return;
            finish({
              status: 'fail',
              success: false,
              e,
              failureStage: 'response',
              failureCode,
              res,
            });
            if (showLoading) runRequestEffect(() => uni.hideLoading());
            if (toastError)
              runRequestEffect(() =>
                toast(`请求失败: ${e instanceof Error ? e.message : JSON.stringify(e)}`, 2000),
              );
            return;
          }
        },
        fail(e) {
          if (finalized || transportEnded) return;
          transportEnded = true;
          activeTask = undefined;
          httpTimer?.end();
          // 只识别宿主约定的明确通知，不用模糊关键词推测。
          const failureCode: RequestFailureCode =
            e.errMsg === 'request:fail timeout'
              ? 'timeout'
              : e.errMsg === 'request:fail abort'
                ? 'aborted'
                : 'network_failed';
          finish({ status: 'fail', success: false, e, failureStage: 'network', failureCode });
          if (showLoading) runRequestEffect(() => uni.hideLoading());
          if (toastError)
            runRequestEffect(() => toast(`请求失败: ${e.errMsg || JSON.stringify(e)}`));
        },
      });
      nativeTask = task;
      if (!enableChunked && !transportEnded) {
        activeTask = task;
        for (const listener of retryHeaderListeners)
          runRequestEffect(() => task.onHeadersReceived?.(listener));
      }
      // timeout 为 0 仅禁用本库的定时器，传给 uni.request 的配置仍受宿主平台限制。
      if (enableChunked && !finalized && config.timeout !== 0) {
        // 库的传输超时只覆盖在途连接，EOF 后不等待业务消息处理。
        streamTimeoutId = setTimeout(() => {
          if (finalized) return;
          httpTimer?.end();
          const e = new Error('Request Timeout');
          finish({
            status: 'fail',
            success: false,
            e,
            failureStage: 'network',
            failureCode: 'timeout',
          });
          runRequestEffect(() => nativeTask?.abort());
          if (showLoading) runRequestEffect(() => uni.hideLoading());
          if (toastError) runRequestEffect(() => toast('请求超时'));
        }, config.timeout ?? 60000);
      }
      const requestTask: RequestTask = Object.assign(task, {
        complete: () =>
          stopStream({ status: 'success', success: true, closeReason: 'caller_completed' }),
        fail: (e: unknown, code?: string | number) =>
          stopStream({
            status: 'fail',
            success: false,
            closeReason: 'business_error',
            failureStage: 'business',
            failureCode: 'business_failed',
            businessCode: code,
            ...(e !== undefined ? { e } : {}),
          }),
      });
      if (enableChunked) {
        // 取消或断流时 success 不会触发，提前保存宿主已经提供的握手信息。
        runRequestEffect(() =>
          task.onHeadersReceived?.((event) => {
            if (finalized) return;
            responseHeader = { ...event.header };
            const status = (event as { statusCode?: number }).statusCode;
            if (typeof status === 'number' && status > 0) httpStatus = status;
            streamReady = !rejectedStream();
          }),
        );
      }
      if (enableChunked || onMessage) {
        streamParser = createSseParser(
          enableChunked ? getBaseToolsConfig().log : undefined,
          config.logExtra,
          onMessage,
          () => !finalized && !streamAborted,
        );
        // @ts-ignore
        task.onChunkReceived?.((res: { data: ArrayBuffer }) => {
          if (finalized || streamAborted) return;
          try {
            if (enableChunked && rejectedStream()) {
              nonStreamBody += errorDecoder.decode(res.data, { stream: true });
              return;
            }
            streamReady = true;
            streamParser?.receive(res.data);
          } catch (e) {
            responseFailed(e);
          }
        });
        const oldAbort = task.abort.bind(task);
        task.abort = () => {
          streamAborted = true;
          if (enableChunked && transportEnded && !finalized) {
            httpTimer?.end();
            finish({
              status: 'fail',
              success: false,
              failureStage: 'network',
              failureCode: 'aborted',
            });
            if (showLoading) runRequestEffect(() => uni.hideLoading());
          }
          // @ts-ignore
          task.offChunkReceived?.();
          oldAbort();
        };
      }
      // 重试期间保持同一个公开任务，取消和响应头监听始终指向当前传输。
      if (!enableChunked && maxRetries && onTaskReady) {
        if (attempts.count > 1) return;
        const logicalTask: RequestTask = {
          complete() {},
          fail() {},
          abort() {
            if (finalized) return;
            const e = { errMsg: 'request:fail abort' };
            finish({
              status: 'fail',
              success: false,
              e,
              failureStage: 'network',
              failureCode: 'aborted',
            });
            runRequestEffect(() => activeTask?.abort());
            if (loading) runRequestEffect(() => uni.hideLoading());
          },
          onHeadersReceived(listener) {
            retryHeaderListeners.add(listener);
            activeTask?.onHeadersReceived?.(listener);
          },
          offHeadersReceived(listener) {
            retryHeaderListeners.delete(listener);
            activeTask?.offHeadersReceived?.(listener);
          },
        };
        runRequestEffect(() => onTaskReady(logicalTask));
      } else {
        // 没有重试时保留原生任务。传输结束后，仍可取消尚未完成的异步转换。
        if (!enableChunked && transformResponse && onTaskReady) {
          const abort = requestTask.abort.bind(requestTask);
          requestTask.abort = () => {
            if (finalized) return;
            if (!transportEnded) return abort();
            finish({
              status: 'fail',
              success: false,
              e: { errMsg: 'request:fail abort' },
              failureStage: 'network',
              failureCode: 'aborted',
            });
            if (loading) runRequestEffect(() => uni.hideLoading());
          };
        }
        runRequestEffect(() => onTaskReady?.(requestTask));
      }
    };
    const prepareFailed = (e: unknown) => {
      if (finalized) return;
      // 同步发送失败没有网络传输，不补造 duration。
      finish({
        status: 'fail',
        success: false,
        e,
        failureStage: 'prepare',
        failureCode: 'request_prepare_failed',
        httpTimer: previousTimer,
      });
      if (loading) runRequestEffect(() => uni.hideLoading());
      if (toastError)
        runRequestEffect(() =>
          toast(`请求失败: ${e instanceof Error ? e.message : JSON.stringify(e)}`, 2000),
        );
    };
    executeAttempt().catch(prepareFailed);
  });
}

function logRequestInfo(options: RequestLogOptions) {
  writeRequestLog(getBaseToolsConfig().log, options);
}
