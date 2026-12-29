import { afterEach, describe, expect, it, vi } from 'vitest';
import { request } from '../../src/web';

describe('web/request', () => {
  it('separates form and text bodies with identical content and caches each independently', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const contentType = new Request('https://example.com', init).headers.get('Content-Type');
      return new Response(JSON.stringify({ code: 0, data: contentType }), {
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const config = {
      url: '/form-text-cache', method: 'POST' as const,
      resKey: 'data', codeKey: 'code', msgKey: 'message', successCode: [0], reloginCode: [],
      cacheTime: 10000, showLoading: false, toastError: false,
    };
    for (const data of [new URLSearchParams({ q: 'abc' }), 'q=abc',
      new URLSearchParams({ q: 'abc' }), 'q=abc']) {
      const expected = data instanceof URLSearchParams
        ? 'application/x-www-form-urlencoded;charset=UTF-8'
        : 'text/plain;charset=UTF-8';
      await expect(request({ ...config, data })).resolves.toBe(expected);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each(['object', 'searchparams'])('caches form-encoded %s bodies by their content', async (kind) => {
    const sent: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.body).toBeInstanceOf(URLSearchParams);
      sent.push(String(init.body));
      return new Response(JSON.stringify({ code: 0, data: sent.length }), {
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const config = {
      url: `/form-cache-${kind}`, method: 'POST' as const,
      header: { 'Content-Type': 'application/x-www-form-urlencoded' },
      resKey: 'data', codeKey: 'code', msgKey: 'message', successCode: [0], reloginCode: [],
      cacheTime: 10000, showLoading: false, toastError: false,
    };
    for (const [region, expected] of [['north', 1], ['north', 1], ['south', 2], ['south', 2]] as const) {
      const values = { region };
      const data = kind === 'object' ? values : new URLSearchParams(values);
      await expect(request({ ...config, data })).resolves.toBe(expected);
    }
    expect(sent).toEqual(['region=north', 'region=south']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('multipart requests skip an existing JSON cache entry with identical data', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ code: 0, data: ++calls })),
    );
    vi.stubGlobal('fetch', fetchMock);
    const config = {
      url: '/multipart-after-json', method: 'POST' as const, data: { region: 'north' },
      resKey: 'data', codeKey: 'code', msgKey: 'message', successCode: [0], reloginCode: [],
      cacheTime: 10000, showLoading: false, toastError: false,
    };
    await expect(request(config)).resolves.toBe(1);
    const header = { 'content-TYPE': 'Multipart/Form-Data; boundary=test' };
    await expect(request({ ...config, header })).resolves.toBe(2);
    expect(fetchMock.mock.calls[1][1].body).toBeInstanceOf(FormData);
    await expect(request(config)).resolves.toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the original cache key when transformRequest creates FormData', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.body).toBeInstanceOf(FormData);
      return new Response(JSON.stringify({ code: 0, data: 'ok' }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const config = {
      url: '/transformed-form-cache', method: 'POST' as const, data: { region: 'north' },
      transformRequest: () => ({ header: { 'Content-Type': 'multipart/form-data' } }),
      resKey: 'data', codeKey: 'code', msgKey: 'message', successCode: [0], reloginCode: [],
      cacheTime: 10000, showLoading: false, toastError: false,
    };
    await expect(request(config)).resolves.toBe('ok');
    await expect(request(config)).resolves.toBe('ok');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each(['file', 'files'])('skips cache for explicitly declared multipart %s', async (field) => {
    const sent: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.body).toBeInstanceOf(FormData);
      const form = init.body as FormData;
      sent.push(await (form.get(field) as Blob).text());
      return new Response(JSON.stringify({ code: 0, data: sent.length }), {
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const config = {
      url: `/auto-multipart-cache-${field}`, method: 'POST' as const,
      header: { 'Content-Type': 'multipart/form-data' },
      resKey: 'data', codeKey: 'code', msgKey: 'message', successCode: [0], reloginCode: [],
      cacheTime: 10000, showLoading: false, toastError: false,
    };
    for (const [index, content] of ['one', 'two'].entries()) {
      const file = new Blob([content]);
      const data = { [field]: field === 'files' ? [file] : file };
      await expect(request({ ...config, data })).resolves.toBe(index + 1);
    }
    expect(sent).toEqual(['one', 'two']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each(['arraybuffer', 'blob', 'formdata'])('does not reuse cache for %s bodies', async (kind) => {
    let count = 0;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      code: 0, data: ++count,
    }), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const defaults = {
      url: `/binary-cache-${kind}`, method: 'POST' as const, resKey: 'data',
      codeKey: 'code', msgKey: 'message', successCode: [0], reloginCode: [],
      cacheTime: 10000, showLoading: false, toastError: false,
    };
    for (const value of [1, 2]) {
      const form = new FormData();
      form.append('value', String(value));
      const data = kind === 'arraybuffer' ? Uint8Array.of(value).buffer :
        kind === 'blob' ? new Blob([String(value)]) : form;
      expect(await request({ ...defaults, data })).toBe(value);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('透传 fetchOptions，并由请求参数控制 method、headers、body 和 signal', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code: 0, data: 'ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      request<string>({
        url: '/request',
        method: 'GET',
        header: { Authorization: 'token' },
        resKey: 'data',
        msgKey: 'message',
        codeKey: 'code',
        successCode: [0],
        reloginCode: [-1],
        fetchOptions: { cache: 'no-store', credentials: 'include' },
        showLoading: false,
        toastError: false,
      }),
    ).resolves.toBe('ok');

    expect(fetchMock).toHaveBeenCalledWith(
      '/request',
      expect.objectContaining({
        cache: 'no-store',
        credentials: 'include',
        method: 'GET',
        headers: { Authorization: 'token' },
        body: undefined,
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it('公共缓存区分方法，忽略请求头和 fetchOptions，跳过文本响应', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ code: 0, data: fetchMock.mock.calls.length }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const baseConfig = {
      url: '/request-cache-key',
      header: { Authorization: 'token-a' },
      resKey: 'data',
      msgKey: 'message',
      codeKey: 'code',
      successCode: [0],
      reloginCode: [-1],
      cacheTime: 60_000,
      showLoading: false,
      toastError: false,
    };

    await expect(request<number>({ ...baseConfig, method: 'GET' })).resolves.toBe(1);
    await expect(request<number>({ ...baseConfig, method: 'GET' })).resolves.toBe(1);
    await expect(request<number>({ ...baseConfig, method: 'POST' })).resolves.toBe(2);
    await expect(
      request<number>({ ...baseConfig, method: 'GET', header: { Authorization: 'token-b' } }),
    ).resolves.toBe(1);
    await expect(
      request<number>({
        ...baseConfig,
        method: 'GET',
        fetchOptions: { credentials: 'include' },
      }),
    ).resolves.toBe(1);
    const textConfig = {
      ...baseConfig, method: 'GET' as const, responseType: 'text' as const,
      transformResponse: (response: unknown) => JSON.parse(response as string),
    };
    await expect(request<number>(textConfig)).resolves.toBe(3);
    await expect(request<number>(textConfig)).resolves.toBe(4);

    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
