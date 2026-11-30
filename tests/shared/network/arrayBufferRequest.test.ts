import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  request as requestWeb,
  setBaseToolsConfig as setWebConfig,
  type RequestConfig as WebConfig,
} from '../../../src/web';
import {
  request as requestUni,
  setBaseToolsConfig as setUniConfig,
  type RequestConfig as UniConfig,
} from '../../../src/uni';
import { createUniConfig } from '../../helpers/uniConfig';

const defaults = {
  url: '/arraybuffer',
  responseType: 'arraybuffer' as const,
  resKey: 'data',
  msgKey: ['message', 'msg'],
  codeKey: 'status',
  successCode: [1],
  reloginCode: [-10],
  showLoading: false,
  toastError: false,
};

describe.each(['web', 'uni'] as const)('%s arraybuffer 响应', (platform) => {
  let body: ArrayBuffer;
  let status: number;
  let headers: Record<string, string>;
  let log: Mock;
  let toast: Mock;
  let login: Mock<[], boolean>;
  let transport: Mock;

  const encode = (text: string) => new TextEncoder().encode(text).buffer;
  const send = (extra: WebConfig & UniConfig = {}) => {
    const config = { ...defaults, ...extra };
    return platform === 'web' ? requestWeb<ArrayBuffer>(config) : requestUni<ArrayBuffer>(config);
  };

  beforeEach(() => {
    body = encode('%PDF-1.7\n文件内容');
    status = 200;
    headers = { 'Content-Type': 'application/pdf' };
    log = vi.fn();
    toast = vi.fn();
    login = vi.fn(() => false);
    setWebConfig({ log, toast, toLogin: login });
    setUniConfig(createUniConfig({ log, onBeforeHref: login }));
    if (platform === 'web') {
      transport = vi.fn(async () => new Response(body, { status, headers }));
      vi.stubGlobal('fetch', transport);
    } else {
      transport = vi.fn((options: UniApp.RequestOptions) => {
        queueMicrotask(() =>
          options.success?.({
            data: body,
            statusCode: status,
            header: headers,
            cookies: [],
            errMsg: 'request:ok',
          }),
        );
        return { abort: vi.fn() };
      });
      vi.stubGlobal('uni', {
        canIUse: () => false,
        getSystemInfoSync: () => ({ platform: 'ios', uniPlatform: 'mp-weixin' }),
        request: transport,
        showToast: (options: unknown) => toast(options),
      });
    }
  });

  afterEach(() => {
    setWebConfig({ log: undefined, toast: undefined, toLogin: undefined });
    setUniConfig(createUniConfig());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('直接返回正常文件，日志保留二进制摘要且不伪造业务码', async () => {
    let endReads = 0;
    await expect(
      send({
        logExtra: {
          get endContext() {
            endReads++;
            return { user: 1 };
          },
        },
      }),
    ).resolves.toEqual(body);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][1]).toMatchObject({
      success: true,
      httpStatus: 200,
      res: `[ArrayBuffer：byteLength=${body.byteLength}]`,
      endContext: { user: 1 },
    });
    expect(log.mock.calls[0][1]).not.toHaveProperty('businessCode');
    expect(endReads).toBe(1);
  });

  it('未配置业务协议时也可直接读取二进制', async () => {
    await expect(
      send({ codeKey: undefined, successCode: undefined, reloginCode: undefined }),
    ).resolves.toEqual(body);
  });

  it.each([
    ['application/json; charset=utf-8', ''],
    ['application/problem+json', '\uFEFF'],
    ['application/octet-stream', '  '],
    ['', '\n'],
    ['application/json', ' '.repeat(100)],
  ])('识别 %s 中的业务错误，保留原错误对象和提示', async (contentType, prefix) => {
    const error = { status: 98765, message: '导出失败' };
    body = encode(prefix + JSON.stringify(error));
    headers = contentType ? { 'Content-Type': contentType } : {};
    await expect(send({ toastError: true })).rejects.toEqual(error);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][1]).toMatchObject({
      success: false,
      businessCode: 98765,
      failureStage: 'business',
      failureCode: 'business_failed',
      res: error,
    });
  });

  it('登录错误不依赖文案字段，并且只触发一次跳登录', async () => {
    const error = { status: -10 };
    body = encode(JSON.stringify(error));
    await expect(send({ toastError: true })).rejects.toEqual(error);
    expect(login).toHaveBeenCalledTimes(1);
    expect(toast).not.toHaveBeenCalled();
    expect(log.mock.calls[0][1]).toMatchObject({ failureCode: 'login_required' });
  });

  it('复用候选路径和独立成功字段，不限定 Java 协议', async () => {
    const error = { meta: { code: 'EXPIRED', success: 0 }, error: { message: '票据失效' } };
    body = encode(JSON.stringify(error));
    await expect(
      send({
        codeKey: ['code', 'meta.code'],
        successKey: 'meta.success',
        successCode: [1],
        reloginCode: ['EXPIRED'],
        msgKey: 'error.message',
      }),
    ).rejects.toEqual(error);
    expect(login).toHaveBeenCalledTimes(1);
  });

  it.each([
    '{"status":1,"data":"保留完整文件"}',
    '{"items":[1,2,3]}',
    '{这是一份 Markdown 文件',
    '',
  ])('保留成功 JSON、普通 JSON、非 JSON 文本和空文件的原始字节：%s', async (text) => {
    body = encode(text);
    headers = { 'Content-Type': 'application/json' };
    await expect(send()).resolves.toEqual(body);
    expect(log.mock.calls[0][1]).not.toHaveProperty('businessCode');
  });

  it('非 2xx 不被业务成功码覆盖，也不进入缓存', async () => {
    status = 500;
    headers = { 'Content-Type': 'application/json' };
    body = encode('{"status":1,"data":"错误响应"}');
    const config = { url: '/arraybuffer/http-error', cacheTime: 60000 };
    await expect(send(config)).rejects.toThrow('HTTP Error 500');
    await expect(send(config)).rejects.toThrow('HTTP Error 500');
    expect(transport).toHaveBeenCalledTimes(2);
    expect(log.mock.calls[0][1]).toMatchObject({
      success: false,
      httpStatus: 500,
      failureStage: 'http',
      failureCode: 'http_failed',
    });
  });

  it('非 2xx 的业务登录错误仍沿用登录处理', async () => {
    status = 403;
    body = encode('{"status":-10}');
    await expect(send()).rejects.toEqual({ status: -10 });
    expect(login).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][1]).toMatchObject({
      failureStage: 'http',
      failureCode: 'http_failed',
    });
  });

  it('非 2xx 的非 JSON 正文仍按 HTTP 错误拒绝', async () => {
    status = 502;
    body = encode('Bad Gateway');
    await expect(send()).rejects.toThrow('HTTP Error 502');
    expect(log.mock.calls[0][1]).toMatchObject({
      failureStage: 'http',
      failureCode: 'http_failed',
    });
  });

  it('缓存命中保持原始字节，不按 resKey 拆解或伪造传输信息', async () => {
    body = encode('{"status":1,"data":"文件"}');
    const config = { url: '/arraybuffer/cache', cacheTime: 60000 };
    await expect(send(config)).resolves.toEqual(body);
    await expect(send(config)).resolves.toEqual(body);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[1][1]).toMatchObject({ success: true, fromCache: true });
    for (const key of ['httpStatus', 'responseHeader', 'networkDurationMs', 'businessCode'])
      expect(log.mock.calls[1][1]).not.toHaveProperty(key);
  });

  it('命中缓存时按当前协议检查业务错误，并保留识别所需的响应头', async () => {
    body = encode(`${' '.repeat(100)}{"status":9}`);
    headers = { 'Content-Type': 'application/json' };
    const config = { url: '/arraybuffer/cache-protocol', cacheTime: 60000 };
    await expect(send({ ...config, successCode: [9] })).resolves.toEqual(body);
    await expect(send(config)).rejects.toEqual({ status: 9 });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[1][1]).toMatchObject({
      success: false,
      fromCache: true,
      businessCode: 9,
    });
  });

  it('二进制缓存区分鉴权头和请求方法', async () => {
    const config = { url: '/arraybuffer/cache-identity', cacheTime: 60000 };
    await send({ ...config, header: { token: 'one' }, method: 'GET' });
    await send({ ...config, header: { token: 'two' }, method: 'GET' });
    await send({ ...config, header: { token: 'two' }, method: 'POST' });
    expect(transport).toHaveBeenCalledTimes(3);
  });

  it('无原生 TextDecoder 时仍能识别包含中文的错误', async () => {
    body = encode('{"status":0,"msg":"生成失败"}');
    vi.stubGlobal('TextDecoder', undefined);
    if (platform === 'web') {
      const response = new Response();
      vi.spyOn(response, 'arrayBuffer').mockResolvedValue(body);
      transport.mockResolvedValue(response);
    }
    await expect(send()).rejects.toEqual({ status: 0, msg: '生成失败' });
  });
});
