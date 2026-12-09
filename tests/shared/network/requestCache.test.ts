import { afterEach, describe, expect, it, vi } from 'vitest';
import { request as requestWeb } from '../../../src/web';
import { request as requestUni } from '../../../src/uni';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each(['web', 'uni'] as const)('%s JSON request cache', (platform) => {
  it('reuses the last transformed response until expiry regardless of function identity', async () => {
    const body = { code: 0, data: 'original' };
    const transport = platform === 'web'
      ? vi.fn(async () => new Response(JSON.stringify(body)))
      : vi.fn((options: UniApp.RequestOptions) => {
          queueMicrotask(() => options.success?.({
            data: body, statusCode: 200, header: {}, cookies: [], errMsg: 'request:ok',
          }));
          return { abort() {} };
        });
    if (platform === 'web') vi.stubGlobal('fetch', transport);
    else vi.stubGlobal('uni', { request: transport });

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
