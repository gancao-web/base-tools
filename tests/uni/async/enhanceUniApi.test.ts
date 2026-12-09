import { afterEach, describe, expect, it, vi } from 'vitest';
import { enhanceUniApi, setBaseToolsConfig } from '../../../src/uni';
import { createUniConfig } from '../../helpers/uniConfig';

type MockOption = {
  success?: (res: { data: string }) => void;
  fail?: (error: unknown) => void;
};

describe('uni/enhanceUniApi', () => {
  it('cleans Loading after a synchronous API failure', async () => {
    const hideLoading = vi.fn();
    vi.stubGlobal('uni', { showLoading: vi.fn(), hideLoading });
    const error = new Error('native failure');
    const enhanced = enhanceUniApi(() => { throw error; });
    await expect(enhanced(undefined, { showLoading: true, toastError: false })).rejects.toBe(error);
    expect(hideLoading).toHaveBeenCalledOnce();
  });

  it('settles asynchronous callbacks even when UI and formatters throw', async () => {
    const effect = vi.fn(() => { throw new Error('UI'); });
    vi.stubGlobal('uni', { showLoading: effect, hideLoading: effect });
    const success = enhanceUniApi((option: MockOption) => {
      queueMicrotask(() => option.success?.({ data: 'ok' }));
    });
    await expect(success(undefined, {
      showLoading: true, toastSuccess: () => { throw new Error('formatter'); },
    })).resolves.toEqual({ data: 'ok' });
    const error = { errMsg: 'network' };
    const fail = enhanceUniApi((option: MockOption) => {
      queueMicrotask(() => option.fail?.(error));
    });
    await expect(fail(undefined, {
      showLoading: true, toastError: () => { throw new Error('formatter'); },
    })).rejects.toBe(error);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('不再在通用增强器中转换响应，调用方可自行处理结果', async () => {
    const showLoading = vi.fn();
    const hideLoading = vi.fn();
    const showToast = vi.fn();
    const log = vi.fn();

    vi.stubGlobal('uni', { showLoading, hideLoading, showToast });
    setBaseToolsConfig(createUniConfig({ log }));

    const api = vi.fn((option: MockOption) => {
      option.success?.({ data: 'response' });
    });
    const request = enhanceUniApi(api, 'uploadFile');
    await expect(request(undefined, { showLoading: true })).resolves.toEqual({ data: 'response' });

    expect(showLoading).toHaveBeenCalledOnce();
    expect(hideLoading).toHaveBeenCalledOnce();
    expect(showToast).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(
      'info',
      expect.objectContaining({ name: 'uploadFile', status: 'success', res: { data: 'response' } }),
    );
  });

  it('底层失败仍支持自定义错误提示', async () => {
    const showToast = vi.fn();

    vi.stubGlobal('uni', { showToast });
    setBaseToolsConfig(createUniConfig());

    const api = vi.fn((option: MockOption) => {
      option.fail?.({ errMsg: 'network error' });
    });
    const request = enhanceUniApi(api, 'uploadFile');

    await expect(request(undefined, { toastError: '上传失败' })).rejects.toEqual({
      errMsg: 'network error',
    });
    expect(showToast).toHaveBeenCalledWith({
      icon: 'none',
      title: '上传失败',
      duration: 1000,
      fail: expect.any(Function),
    });
  });
});
