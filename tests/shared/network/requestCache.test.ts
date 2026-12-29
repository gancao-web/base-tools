import { afterEach, describe, expect, it, vi } from 'vitest';
import { request as requestWeb, setBaseToolsConfig as setWeb } from '../../../src/web';
import { request as requestUni, setBaseToolsConfig as setUni } from '../../../src/uni';
import { createUniConfig } from '../../helpers/uniConfig';

afterEach(() => {
  setWeb({ log: undefined });
  setUni(createUniConfig());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each(['web', 'uni'] as const)('%s JSON request cache', (platform) => {
  const body = { code: 0, data: 'original' };

  function mockTransport() {
    const transport = platform === 'web'
      ? vi.fn(async (_url: string, _options: RequestInit) => new Response(JSON.stringify(body)))
      : vi.fn((options: UniApp.RequestOptions) => {
          queueMicrotask(() => options.success?.({
            data: body, statusCode: 200, header: {}, cookies: [], errMsg: 'request:ok',
          }));
          return { abort() {} };
        });
    if (platform === 'web') vi.stubGlobal('fetch', transport);
    else vi.stubGlobal('uni', { request: transport });
    return transport;
  }

  it('按转换前的地址、方法和参数复用公共数据，命中时跳过转换', async () => {
    const log = vi.fn();
    if (platform === 'web') setWeb({ log });
    else setUni(createUniConfig({ log }));
    const transport = mockTransport();
    let nonce = 0;
    const transformRequest = vi.fn(async () => ({
      url: '/gateway', header: { nonce: String(++nonce) }, data: { ciphertext: String(nonce) },
    }));
    const transformResponse = vi.fn(() => ({ code: 0, data: 'public' }));
    const send = (url: string, region: string, trace: string, method: 'GET' | 'POST' = 'POST') => {
      const config = {
        url, method, data: { region }, header: { trace }, transformRequest, transformResponse,
        resKey: 'data', codeKey: 'code', msgKey: 'message', successCode: [0], reloginCode: [],
        cacheTime: 10000, showLoading: false,
      };
      return platform === 'web' ? requestWeb<string>(config) : requestUni<string>(config);
    };
    await expect(send('/areas', 'north', 'one')).resolves.toBe('public');
    await expect(send('/areas', 'north', 'two')).resolves.toBe('public');
    expect(transport).toHaveBeenCalledOnce();
    expect(transformRequest).toHaveBeenCalledOnce();
    expect(transformResponse).toHaveBeenCalledOnce();
    expect(log.mock.calls[1][1]).toMatchObject({ fromCache: true, attemptCount: 0 });

    await send('/areas', 'south', 'two');
    await send('/areas', 'north', 'two', 'GET');
    await send('/cities', 'north', 'two');
    expect(transport).toHaveBeenCalledTimes(4);
  });

  it('普通参数转换为 ArrayBuffer 后仍按原始参数缓存 JSON 响应', async () => {
    const transport = mockTransport();
    const transformRequest = vi.fn(() => ({ data: Uint8Array.of(1, 2).buffer }));
    const send = (region: string) => {
      const config = {
        url: '/cache-encrypted', method: 'POST' as const, data: { region }, transformRequest,
        cacheTime: 10000, showLoading: false, resKey: 'data', codeKey: 'code', msgKey: 'message',
        successCode: [0], reloginCode: [],
      };
      return platform === 'web' ? requestWeb<string>(config) : requestUni<string>(config);
    };
    await expect(send('north')).resolves.toBe('original');
    const options = transport.mock.calls[0][platform === 'web' ? 1 : 0];
    expect(options).toHaveProperty(platform === 'web' ? 'body' : 'data', expect.any(ArrayBuffer));
    await expect(send('north')).resolves.toBe('original');
    expect(transformRequest).toHaveBeenCalledOnce();
    expect(transport).toHaveBeenCalledOnce();
    await send('south');
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('转换前声明 multipart 时跳过缓存，即使转换后发送普通对象', async () => {
    const transport = mockTransport();
    const config = {
      url: '/cache-original-multipart', method: 'POST' as const, data: { region: 'north' },
      header: { 'Content-Type': 'multipart/form-data' },
      transformRequest: () => ({ header: { 'Content-Type': 'application/json' } }),
      cacheTime: 10000, showLoading: false, resKey: 'data', codeKey: 'code', msgKey: 'message',
      successCode: [0], reloginCode: [],
    };
    const send = () => platform === 'web' ? requestWeb(config) : requestUni(config);
    await send();
    await send();
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('默认键序列化失败时跳过缓存，仍允许转换并发送请求', async () => {
    const transport = mockTransport();
    const transformRequest = vi.fn(() => ({ data: { id: '42' } }));
    const config = {
      url: '/cache-bigint', method: 'POST' as const, data: { id: BigInt(42) },
      transformRequest, cacheTime: 10000, showLoading: false, resKey: 'data',
      codeKey: 'code', msgKey: 'message', successCode: [0], reloginCode: [],
    };
    const send = () => platform === 'web' ? requestWeb<string>(config) : requestUni<string>(config);
    await expect(send()).resolves.toBe('original');
    await expect(send()).resolves.toBe('original');
    expect(transformRequest).toHaveBeenCalledTimes(2);
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('自定义键使用转换前的上下文，可忽略动态参数并按业务维度隔离', async () => {
    const transport = mockTransport();
    const getCacheKey = vi.fn(({ url, method, header, data }) =>
      JSON.stringify([url, method, header.shop, data.region]),
    );
    const send = (shop: string, timestamp: number) => {
      const config = {
        url: '/custom-areas', data: { region: 'north', timestamp }, header: { shop },
        getCacheKey, cacheTime: 10000, showLoading: false, resKey: 'data',
        codeKey: 'code', msgKey: 'message', successCode: [0], reloginCode: [],
        transformRequest: () => ({ url: '/gateway', header: { nonce: String(timestamp) } }),
      };
      return platform === 'web' ? requestWeb(config) : requestUni(config);
    };
    await send('A', 1);
    await send('A', 2);
    expect(transport).toHaveBeenCalledOnce();
    expect(getCacheKey).toHaveBeenCalledWith({
      url: '/custom-areas', method: 'GET', header: { shop: 'A' }, data: { region: 'north', timestamp: 1 },
    });
    await send('B', 2);
    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport.mock.calls[0][platform === 'web' ? 1 : 0]).not.toHaveProperty('getCacheKey');
  });

  it('返回 false 跳过读写，关闭缓存时不调用 getCacheKey', async () => {
    const transport = mockTransport();
    let bypass = false;
    const getCacheKey = vi.fn((): string | false => bypass ? false : 'areas');
    const send = (cacheTime = 10000) => {
      const config = {
        url: '/cache-bypass', getCacheKey, cacheTime, showLoading: false, resKey: 'data',
        codeKey: 'code', msgKey: 'message', successCode: [0], reloginCode: [],
        transformResponse: () => ({ code: 0, data: transport.mock.calls.length }),
      };
      return platform === 'web' ? requestWeb(config) : requestUni(config);
    };
    await expect(send()).resolves.toBe(1);
    bypass = true;
    await expect(send()).resolves.toBe(2);
    await expect(send()).resolves.toBe(3);
    bypass = false;
    await expect(send()).resolves.toBe(1);
    await expect(send(0)).resolves.toBe(4);
    expect(getCacheKey).toHaveBeenCalledTimes(4);
  });

  it('reuses the last transformed response until expiry regardless of function identity', async () => {
    const transport = mockTransport();
    const defaults = {
      url: `/cache-transform-${platform}`, resKey: 'data', codeKey: 'code', msgKey: 'message',
      successCode: [0], reloginCode: [], cacheTime: 10000, showLoading: false, toastError: false,
    };
    const send = (config: typeof defaults & { transformResponse: () => typeof body }) =>
      platform === 'web' ? requestWeb(config) : requestUni(config);
    const first = vi.fn(() => ({ code: 0, data: 'first' }));
    const second = vi.fn(() => ({ code: 0, data: 'second' }));
    await expect(send({ ...defaults, transformResponse: first })).resolves.toBe('first');
    await expect(send({ ...defaults, transformResponse: first })).resolves.toBe('first');
    expect(transport).toHaveBeenCalledTimes(1);
    await expect(send({ ...defaults, transformResponse: second })).resolves.toBe('first');
    await expect(send({ ...defaults, transformResponse: second, successCode: [1] }))
      .rejects.toEqual({ code: 0, data: 'first' });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();

    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10001);
    await expect(send({ ...defaults, transformResponse: second })).resolves.toBe('second');
    expect(transport).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledOnce();

    await expect(send({ ...defaults, cacheTime: 0, transformResponse: second })).resolves.toBe('second');
    expect(transport).toHaveBeenCalledTimes(3);
  });
});
