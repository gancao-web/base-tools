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

  it('only excludes selected transformed headers from the cache key', async () => {
    const log = vi.fn();
    if (platform === 'web') setWeb({ log });
    else setUni(createUniConfig({ log }));
    const transport = mockTransport();
    const send = (id: string, token: string, cacheIgnoreHeaders?: readonly string[]) => {
      const config = {
        url: `/cache-headers-${platform}`, resKey: 'data', codeKey: 'code', msgKey: 'message',
        successCode: [0], reloginCode: [], cacheTime: 10000, showLoading: false, cacheIgnoreHeaders,
        transformRequest: () => ({ header: { 'X-Request-Id': id, token } }),
      };
      return platform === 'web' ? requestWeb(config) : requestUni(config);
    };
    const ignore = ['x-request-ID'] as const;
    await send('one', 'A', ignore);
    await send('two', 'A', ignore);
    expect(transport).toHaveBeenCalledOnce();
    const options = transport.mock.calls[0][platform === 'web' ? 1 : 0];
    expect(options).not.toHaveProperty('cacheIgnoreHeaders');
    expect(options).toHaveProperty(platform === 'web' ? 'headers' : 'header',
      expect.objectContaining({ 'X-Request-Id': 'one' }));
    expect(log.mock.calls[1][1]).toMatchObject({ fromCache: true, header: { 'X-Request-Id': 'two' } });

    await send('three', 'B', ignore);
    await send('four', 'B');
    await send('five', 'B', []);
    expect(transport).toHaveBeenCalledTimes(4);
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
