import { afterEach, describe, expect, it, vi } from 'vitest';
import { request as web, setBaseToolsConfig as setWeb } from '../../../src/web';
import { request as uniRequest, setBaseToolsConfig as setUni } from '../../../src/uni';
import { createUniConfig } from '../../helpers/uniConfig';
import type { TransformResponseContext } from '../../../src/shared/network/response';
import type { RequestConfigBase as WebConfig, ResponseInfo } from '../../../src/web';
import type { RequestConfigBase as UniConfig, ResponseInfo as UniResponseInfo } from '../../../src/uni';

const base = {
  url: '/retry', method: 'POST' as const, resKey: 'data', codeKey: 'code', msgKey: 'message',
  successCode: [0], reloginCode: [], toastError: false, showLoading: false,
};

afterEach(() => {
  setWeb({ log: undefined, showLoading: undefined, hideLoading: undefined });
  setUni(createUniConfig());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('兼容 Omit 封装、配置合并、动态开关和同步响应转换', async () => {
  function webApi(options: Omit<WebConfig, 'url'>, enableChunked: boolean) {
    return web({ ...options, url: base.url, enableChunked, transformResponse: (res) => res });
  }
  function uniApi(options: Omit<UniConfig, 'url'>, enableChunked: boolean) {
    return uniRequest({ ...options, url: base.url, enableChunked, transformResponse: (res) => res });
  }
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"code":0,"data":1}')));
  vi.stubGlobal('uni', {
    request(options: UniApp.RequestOptions) {
      queueMicrotask(() => options.success?.({
        data: { code: 0, data: 1 }, statusCode: 200, header: {}, cookies: [], errMsg: 'request:ok',
      }));
      return { abort() {} };
    },
  });
  await expect(webApi(base, false)).resolves.toBe(1);
  await expect(uniApi(base, false)).resolves.toBe(1);
});

it.each(['', 'Unauthorized', '<html>Unauthorized</html>'])('Web 非 JSON HTTP 错误可按状态码重试：%s', async (body) => {
  const transport = vi.fn()
    .mockResolvedValueOnce(new Response(body, { status: 401 }))
    .mockResolvedValueOnce(new Response('{"code":0,"data":"ok"}'));
  vi.stubGlobal('fetch', transport);
  const shouldRetry = vi.fn((res: unknown, ctx: TransformResponseContext) => {
    expect(res).toEqual({ message: body });
    return ctx.statusCode === 401;
  });
  await expect(web({
    ...base, maxRetries: 1, shouldRetry,
    transformResponse: async (res) => typeof res === 'string' ? { message: res } : res,
  })).resolves.toBe('ok');
  expect(transport).toHaveBeenCalledTimes(2);
  expect(shouldRetry).toHaveBeenCalledOnce();
});

it('Web 非 JSON HTTP 错误保留状态和正文，跳过转换时不暴露原始密文', async () => {
  setWeb({ log: undefined });
  const onResponse = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('Bad Gateway', { status: 502 })));
  await expect(web({ ...base, onResponse })).rejects.toThrow('HTTP Error 502');
  expect(onResponse.mock.calls[0][0]).toMatchObject({ statusCode: 502, data: 'Bad Gateway' });
  await expect(web({ ...base, onResponse, transformResponse: () => 'unused' }))
    .rejects.toThrow('HTTP Error 502');
  expect(onResponse.mock.calls[1][0]).toMatchObject({ statusCode: 502, data: undefined });
  expect(onResponse).toHaveBeenCalledTimes(2);
});

it.each([
  { maxRetries: 0, retry: true, sent: 1 },
  { maxRetries: 1, retry: false, sent: 1 },
  { maxRetries: 1, retry: true, sent: 2 },
])('Web 未重试或次数耗尽时保留原 HTTP 错误和日志：%o', async ({ maxRetries, retry, sent }) => {
  const log = vi.fn();
  setWeb({ log });
  const transport = vi.fn(async () => new Response('Bad Gateway', { status: 502 }));
  vi.stubGlobal('fetch', transport);
  const transformResponse = vi.fn(() => ({ code: 0 }));
  const shouldRetry = vi.fn(() => retry);
  await expect(web({ ...base, maxRetries, transformResponse, shouldRetry }))
    .rejects.toThrow('HTTP Error 502: Bad Gateway');
  expect(transport).toHaveBeenCalledTimes(sent);
  expect(transformResponse).toHaveBeenCalledTimes(maxRetries);
  expect(shouldRetry).toHaveBeenCalledTimes(maxRetries);
  expect(log).toHaveBeenCalledOnce();
  expect(log.mock.calls[0][1]).toMatchObject({
    failureStage: 'http', failureCode: 'http_failed', res: 'Bad Gateway',
  });
});

describe.each(['web', 'uni'] as const)('%s 普通请求异步转换与重试', (platform) => {
  type Data = { nested: { value: number } };
  function send(config: typeof base & {
    data?: Data;
    cacheTime?: number;
    maxRetries?: number;
    onTaskReady?: (task: { abort(): void }) => void;
    onResponse?: (info: ResponseInfo) => void;
    transformRequest?: (context: { data?: Data }) => { data?: Data };
    transformResponse?: (body: unknown, context: TransformResponseContext) => Promise<Record<string, unknown>>;
    shouldRetry?: (body: unknown, context: TransformResponseContext) => boolean | Promise<boolean>;
  }) {
    return platform === 'web' ? web(config) : uniRequest(config);
  }
  function setup(log?: ReturnType<typeof vi.fn>, holdSecond = false) {
    const showLoading = vi.fn();
    const hideLoading = vi.fn();
    const abort = vi.fn();
    const bodies: unknown[] = [];
    const headers = { 'X-Response-Id': 'abc' };
    setWeb({ log, showLoading, hideLoading });
    setUni(createUniConfig({ log }));
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body ?? 'null')));
      if (holdSecond && bodies.length === 2) {
        return new Promise<Response>((_, reject) => {
          init.signal?.addEventListener('abort', () => {
            abort();
            reject(new DOMException('cancelled', 'AbortError'));
          });
        });
      }
      return new Response('{"code":42}', { status: 409, headers });
    }));
    vi.stubGlobal('uni', {
      showLoading, hideLoading,
      request: vi.fn((options: UniApp.RequestOptions) => {
        bodies.push(options.data);
        if (holdSecond && bodies.length === 2) return { abort };
        queueMicrotask(() => options.success?.({
          data: { code: 42 }, statusCode: 409, header: headers, cookies: [], errMsg: 'request:ok',
        }));
        return { abort };
      }),
    });
    return { showLoading, hideLoading, bodies, abort };
  }

  it('未开日志或转换时也能观察 HTTP 和业务失败，回调异常不改变拒绝值', async () => {
    setup();
    const responses: UniResponseInfo[] = [];
    await expect(send({
      ...base,
      onResponse(info) {
        responses.push(info);
        throw new Error('observer failed');
      },
    })).rejects.toEqual({ code: 42 });
    expect(responses).toHaveLength(1);
    expect(responses[0]).toMatchObject({
      statusCode: 409, header: { 'x-response-id': 'abc' }, data: { code: 42 },
    });
    if (platform === 'uni')
      expect(vi.mocked(uni.request).mock.calls[0][0]).not.toHaveProperty('onResponse');
  });

  it('最终响应在字段提取前交付，异步回调拒绝不影响成功结果', async () => {
    setup();
    const order: string[] = [];
    const onResponse = vi.fn(async () => {
      order.push('observed');
      throw new Error('observer rejected');
    });
    const result = await send({
      ...base,
      onResponse,
      async transformResponse() {
        return {
          code: 0,
          get data() {
            order.push('extracted');
            return 7;
          },
        };
      },
    });
    expect(result).toBe(7);
    expect(order).toEqual(['observed', 'extracted']);
    expect(onResponse).toHaveBeenCalledOnce();
  });

  it('网络失败没有 HTTP 响应', async () => {
    setup();
    const onResponse = vi.fn();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network')));
    vi.stubGlobal('uni', {
      request(options: UniApp.RequestOptions) {
        queueMicrotask(() => options.fail?.({ errMsg: 'request:fail' }));
        return { abort() {} };
      },
    });
    await expect(send({ ...base, onResponse })).rejects.toBeDefined();
    expect(onResponse).not.toHaveBeenCalled();
  });

  it('关闭日志时仍传入响应头，默认不调用重试判断', async () => {
    setup();
    const shouldRetry = vi.fn(() => true);
    const result = send({
      ...base, shouldRetry,
      async transformResponse(body, ctx) {
        expect(body).toEqual({ code: 42 });
        expect(ctx).toMatchObject({
          header: { 'x-response-id': 'abc' }, statusCode: 409, attempt: 1, canRetry: false,
        });
        return { code: 0, data: 'ok' };
      },
    });
    await expect(result).resolves.toBe('ok');
    expect(shouldRetry).not.toHaveBeenCalled();
  });

  it('用独立原始参数重发，仅最终结果触发业务处理、缓存和日志', async () => {
    const log = vi.fn();
    const { showLoading, hideLoading, bodies } = setup(log);
    const onTaskReady = vi.fn();
    const onResponse = vi.fn();
    const data = { nested: { value: 0 } };
    const shouldRetry = vi.fn(async (res: unknown, ctx: TransformResponseContext) => {
      expect(res).toEqual({ code: 7, data: 1 });
      expect(ctx).toMatchObject({ attempt: 1, canRetry: true });
      return true;
    });
    const config = {
      ...base, data, showLoading: true, onTaskReady, onResponse, maxRetries: 1, shouldRetry, cacheTime: 10000,
      transformRequest({ data: input }: { data?: typeof data }) {
        input!.nested.value++;
        return { data: input };
      },
      async transformResponse(_: unknown, ctx: TransformResponseContext) {
        return { code: ctx.canRetry ? 7 : 0, data: ctx.attempt };
      },
    };
    await expect(send(config)).resolves.toBe(2);
    expect(onResponse).toHaveBeenCalledOnce();
    expect(onResponse.mock.calls[0][0]).toMatchObject({
      statusCode: 409, header: { 'x-response-id': 'abc' }, data: { code: 0, data: 2 },
    });
    expect(data.nested.value).toBe(0);
    expect(bodies).toEqual([{ nested: { value: 1 } }, { nested: { value: 1 } }]);
    for (const effect of [shouldRetry, onTaskReady, showLoading, hideLoading, log])
      expect(effect).toHaveBeenCalledOnce();
    expect(log.mock.calls[0][1]).toMatchObject({ attemptCount: 2, success: true, data });
    await expect(send(config)).resolves.toBe(2);
    expect(onResponse).toHaveBeenCalledOnce();
    expect(bodies).toHaveLength(2);
    expect(shouldRetry).toHaveBeenCalledOnce();
  });

  it('到达上限后返回最后的业务失败', async () => {
    const { bodies } = setup();
    const shouldRetry = vi.fn(() => true);
    await expect(send({ ...base, maxRetries: 2, shouldRetry })).rejects.toEqual({ code: 42 });
    expect(shouldRetry).toHaveBeenCalledTimes(2);
    expect(bodies).toHaveLength(3);
  });

  it.each(['transformResponse', 'shouldRetry'] as const)('%s 拒绝时保留原异常', async (hook) => {
    const log = vi.fn();
    const { bodies } = setup(log);
    const error = new Error(hook);
    const fail = async () => { throw error; };
    const onResponse = vi.fn();
    const result = send({ ...base, onResponse, maxRetries: 1, shouldRetry: () => true, [hook]: fail });
    await expect(result).rejects.toBe(error);
    expect(onResponse).toHaveBeenCalledOnce();
    expect(onResponse.mock.calls[0][0]).toMatchObject({
      statusCode: 409, data: hook === 'transformResponse' ? undefined : { code: 42 },
    });
    expect(bodies).toHaveLength(1);
    expect(log.mock.calls[0][1].failureCode).toBe(
      hook === 'shouldRetry' ? 'response_retry_failed' : 'response_transform_failed',
    );
  });

  it('第一次拿到的任务可以取消第二次传输', async () => {
    const { bodies, abort } = setup(undefined, true);
    let task!: { abort(): void };
    const onTaskReady = vi.fn((value: typeof task) => { task = value; });
    const onResponse = vi.fn();
    const result = send({ ...base, maxRetries: 1, shouldRetry: () => true, onTaskReady, onResponse });
    await vi.waitFor(() => expect(bodies).toHaveLength(2));
    task.abort();
    await expect(result).rejects.toBeDefined();
    expect(abort).toHaveBeenCalledOnce();
    expect(onTaskReady).toHaveBeenCalledOnce();
    expect(onResponse).not.toHaveBeenCalled();
  });

  it('等待重试判断期间取消，迟到的 true 不会重发', async () => {
    const log = vi.fn();
    const { bodies, hideLoading } = setup(log);
    let task!: { abort(): void };
    let release!: (value: boolean) => void;
    const onResponse = vi.fn();
    const result = send({
      ...base, showLoading: true, maxRetries: 1, onResponse,
      onTaskReady(value) { task = value; },
      shouldRetry: () => new Promise<boolean>((resolve) => { release = resolve; }),
    });
    await vi.waitFor(() => expect(release).toBeDefined());
    task.abort();
    await expect(result).rejects.toBeDefined();
    release(true);
    await Promise.resolve();
    expect(bodies).toHaveLength(1);
    expect(hideLoading).toHaveBeenCalledOnce();
    expect(onResponse).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0][1].failureCode).toBe('aborted');
  });
});
