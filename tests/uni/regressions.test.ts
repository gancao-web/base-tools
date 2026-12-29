import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authorize, downloadFile, href, request, setBaseToolsConfig } from '../../src/uni';
import { createUniConfig } from '../helpers/uniConfig';

beforeEach(() => setBaseToolsConfig(createUniConfig()));
afterEach(() => {
  setBaseToolsConfig(createUniConfig());
  vi.unstubAllGlobals();
});

describe('Uni request and download cache', () => {
  it('does not cache requests with original binary data', async () => {
    let count = 0;
    const transport = vi.fn((options: UniApp.RequestOptions) => {
      const value = ++count;
      queueMicrotask(() => options.success?.({
        data: { code: 0, data: value }, statusCode: 200, header: {}, cookies: [], errMsg: 'request:ok',
      }));
      return { abort: vi.fn() };
    });
    vi.stubGlobal('uni', { request: transport });
    const defaults = {
      url: '/binary-cache-regression', method: 'POST' as const, resKey: 'data',
      codeKey: 'code', msgKey: 'message', successCode: [0], reloginCode: [],
      cacheTime: 10000, showLoading: false, toastError: false,
    };
    expect(await request({ ...defaults, data: Uint8Array.of(1).buffer })).toBe(1);
    expect(await request({ ...defaults, data: Uint8Array.of(2).buffer })).toBe(2);
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('partitions downloads by actual URL and authorization headers', async () => {
    let count = 0;
    const transport = vi.fn((options: UniApp.DownloadFileOption) => {
      const tempFilePath = `/tmp/download-${++count}`;
      queueMicrotask(() => options.success?.({ tempFilePath, statusCode: 200 }));
      return {};
    });
    vi.stubGlobal('uni', { downloadFile: transport });
    setBaseToolsConfig(createUniConfig({ hostFile: 'https://a.example/' }));
    expect(await downloadFile({ url: 'invoice.pdf', header: { Authorization: 'A' } })).toBe('/tmp/download-1');
    expect(await downloadFile({ url: 'invoice.pdf', header: { authorization: 'A' } })).toBe('/tmp/download-1');
    expect(await downloadFile({ url: 'invoice.pdf', header: { Authorization: 'B' } })).toBe('/tmp/download-2');
    setBaseToolsConfig(createUniConfig({ hostFile: 'https://b.example/' }));
    expect(await downloadFile({ url: 'invoice.pdf', header: { Authorization: 'B' } })).toBe('/tmp/download-3');
    expect(await downloadFile({ url: 'invoice.pdf', header: { Authorization: 'B' }, cacheFile: false })).toBe('/tmp/download-4');
    expect(transport).toHaveBeenCalledTimes(4);
  });

  it('ignores headers for public JSON, separates methods and bypasses text responses', async () => {
    let count = 0;
    const transport = vi.fn((options: UniApp.RequestOptions) => {
      const value = ++count;
      queueMicrotask(() => options.success?.({
        data: { code: 0, data: value }, statusCode: 200, header: {}, cookies: [], errMsg: 'request:ok',
      }));
      return { abort: vi.fn() };
    });
    vi.stubGlobal('uni', { request: transport });
    const defaults = {
      url: '/cache-regression', resKey: 'data', codeKey: 'code', msgKey: 'message',
      successCode: [0], reloginCode: [-1], cacheTime: 10000, showLoading: false, toastError: false,
    };
    expect(await request({ ...defaults, header: { token: 'A' } })).toBe(1);
    expect(await request({ ...defaults, header: { token: 'A' } })).toBe(1);
    expect(await request({ ...defaults, header: { token: 'B' } })).toBe(1);
    expect(await request({ ...defaults, header: { token: 'B' }, method: 'POST' })).toBe(2);
    expect(await request({ ...defaults, header: { token: 'B' }, dataType: 'text' })).toBe(3);
    expect(await request({ ...defaults, header: { token: 'B' }, dataType: 'text' })).toBe(4);
    expect(transport).toHaveBeenCalledTimes(4);
  });

  it('returns a cached download even when logging throws', async () => {
    const transport = vi.fn((options: UniApp.DownloadFileOption) => {
      queueMicrotask(() => options.success?.({ tempFilePath: '/tmp/file', statusCode: 200 }));
      return {};
    });
    vi.stubGlobal('uni', { downloadFile: transport });
    const option = { url: '/cached-download-regression' };
    expect(await downloadFile(option)).toBe('/tmp/file');
    setBaseToolsConfig(createUniConfig({ log: () => { throw new Error('logger'); } }));
    await expect(downloadFile(option)).resolves.toBe('/tmp/file');
    expect(transport).toHaveBeenCalledOnce();
  });
});

describe('Uni external navigation', () => {
  it('passes the full URL and honors navigation mode', () => {
    const redirectTo = vi.fn();
    vi.stubGlobal('uni', { redirectTo });
    setBaseToolsConfig(createUniConfig({ pathWebview: '/pages/webview?theme=dark', isLogin: () => true }));
    const url = 'https://example.com/path?a=1&name=中文#section';
    href(url, { mode: 'redirectTo', needLogin: true, throttle: 0 });
    expect(redirectTo).toHaveBeenCalledWith({
      url: `/pages/webview?theme=dark&url=${encodeURIComponent(url)}`,
    });
  });

  it('checks login before opening an external URL', () => {
    const navigateTo = vi.fn();
    vi.stubGlobal('uni', { navigateTo });
    href('https://example.com/private', { needLogin: true, throttle: 0 });
    expect(navigateTo).toHaveBeenCalledWith({ url: '/pages/login/index' });
    expect(navigateTo).toHaveBeenCalledOnce();
  });

  it('throttles duplicate external navigation', () => {
    const navigateTo = vi.fn();
    vi.stubGlobal('uni', { navigateTo });
    href('https://example.com/throttle');
    href('https://example.com/throttle');
    expect(navigateTo).toHaveBeenCalledOnce();
  });
});

describe('Uni authorization', () => {
  it('waits for a first-time grant before resolving', async () => {
    let grant!: () => void;
    const showModal = vi.fn();
    vi.stubGlobal('uni', {
      getSetting: (options: UniApp.GetSettingOptions) => options.success?.({
        authSetting: {} as UniApp.GetSettingSuccessResult['authSetting'],
        subscriptionsSetting: { mainSwitch: false, itemSettings: {} },
      }),
      authorize: (options: UniApp.AuthorizeOptions) => { grant = () => options.success?.({}); },
      showModal,
    });
    let done = false;
    const result = authorize('scope.writePhotosAlbum', 'permission').then(() => { done = true; });
    await Promise.resolve();
    await Promise.resolve();
    expect(done).toBe(false);
    grant();
    await result;
    expect(done).toBe(true);
    expect(showModal).not.toHaveBeenCalled();
  });

  it.each([true, false])('checks the setting result after guidance: %s', async (allowed) => {
    vi.stubGlobal('uni', {
      getSetting: (options: UniApp.GetSettingOptions) => options.success?.({
        authSetting: {} as UniApp.GetSettingSuccessResult['authSetting'],
        subscriptionsSetting: { mainSwitch: false, itemSettings: {} },
      }),
      authorize: (options: UniApp.AuthorizeOptions) => options.fail?.({ errMsg: 'denied' }),
      showModal: (options: UniApp.ShowModalOptions) => options.success?.({ confirm: true, cancel: false }),
      openSetting: (options: UniApp.OpenSettingOptions) => options.success?.({
        authSetting: { 'scope.writePhotosAlbum': allowed },
      }),
    });
    const result = authorize('scope.writePhotosAlbum', 'permission');
    if (allowed) await expect(result).resolves.toBeUndefined();
    else await expect(result).rejects.toThrow('User not authorized');
  });

  it('rejects cancelled guidance without opening settings', async () => {
    const openSetting = vi.fn();
    vi.stubGlobal('uni', {
      getSetting: (options: UniApp.GetSettingOptions) => options.success?.({
        authSetting: {} as UniApp.GetSettingSuccessResult['authSetting'],
        subscriptionsSetting: { mainSwitch: false, itemSettings: {} },
      }),
      authorize: (options: UniApp.AuthorizeOptions) => options.fail?.({ errMsg: 'denied' }),
      showModal: (options: UniApp.ShowModalOptions) => options.success?.({ confirm: false, cancel: true }),
      openSetting,
    });
    await expect(authorize('scope.writePhotosAlbum', 'permission')).rejects.toThrow('User not authorized');
    expect(openSetting).not.toHaveBeenCalled();
  });
});
