import { getBaseToolsConfig, getFileUrl, enhanceUniApi } from '../index';
import { toLogin } from '../router';
import { runRequestEffect } from '../../shared/network/requestLog';
import {
  hasUploadResponseConfig,
  createUploadLog,
  resolveUploadToastError,
  transformUploadResponse,
  UploadBusinessError,
  type UploadResponseConfig,
} from '../../shared/network/upload';
import type { UniApiConfig } from '../index';

const downloadFiles = new Map<string, string>();

function downloadFileApi(option: UniApp.DownloadFileOption) {
  const { success, fail } = option;
  return uni.downloadFile({
    ...option,
    success(res) {
      if (res.statusCode === 200) {
        success?.(res);
      } else {
        fail?.({ errMsg: `downloadFile fail: ${res.statusCode}` });
      }
    },
  });
}

/**
 * 上传所需的额外参数，最终合并到 uni.uploadFile 的 formData。
 * 不同目标平台对值的转换规则可能不同；对象和数组应按接口协议提前序列化。
 */
export type UploadData = Record<string, unknown>;

/** 对外错误与 request 一致：业务失败为原始响应，传输失败为平台错误。 */
export type UploadError = UniApp.GeneralCallbackResult | Record<string, unknown>;

/** 上传配置，除任务能力外支持与 request 一致的业务响应解析。 */
export type UploadConfig = UniApiConfig<any, UploadError, UniApp.UploadTask> & UploadResponseConfig;

/**
 * 下载文件
 * @param path 完整/相对文件地址
 * @param option 选项文档: http://uniapp.dcloud.io/api/request/network-file?id=downloadfile
 * @param option.cacheFile 多次下载相同地址,是否优先取已下载的缓存文件, 默认值为 true (程序退出,缓存消失)
 * @example
 * const tempFilePath = await downloadFile({ url: 'xx' });
 * const tempFilePath = await downloadFile({ url: 'xx' }, {showLoading = '下载中...', toastSuccess = '下载成功', toastError = '下载失败'});
 * const tempFilePath = await downloadFile({ url: 'xx' }, {onTaskReady}); // 获取task对象,用于监听下载进度
 */
export async function downloadFile(
  option: UniApp.DownloadFileOption & { cacheFile?: boolean },
  config?: UniApiConfig,
) {
  const { cacheFile = true, url } = option;
  const fillUrl = getFileUrl(url);
  const fillOption = { ...option, url: fillUrl };

  const cacheKey = cacheFile
    ? JSON.stringify({
        url: fillUrl,
        header: Object.entries(option.header || {})
          .map(([key, value]) => [key.toLowerCase(), String(value)])
          .sort(([left], [right]) => left.localeCompare(right)),
      })
    : '';
  const cached = cacheFile ? downloadFiles.get(cacheKey) : undefined;
  if (cached !== undefined) {
    const res = cached;
    const { log } = getBaseToolsConfig();
    runRequestEffect(() =>
      log?.('info', { name: 'downloadFile', status: 'success', option, res, fromCache: true }),
    );
    return res;
  }

  const { tempFilePath } = await enhanceUniApi(downloadFileApi, 'downloadFile')(fillOption, config);

  if (cacheFile) downloadFiles.set(cacheKey, tempFilePath);

  return tempFilePath;
}

/**
 * 加载字体
 * @param option.family 字体名称
 * @param option.url 字体文件地址
 * @example
 * await loadFontFace({ family: 'xx', url: 'https://xx.ttf'});
 */
export function loadFontFace(
  option: Omit<UniApp.LoadFontFaceOptions, 'source'> & { url: string },
  config?: UniApiConfig,
) {
  return enhanceUniApi(uni.loadFontFace, 'loadFontFace')(
    { global: true, source: `url(${option.url})`, ...option },
    config,
  );
}

/**
 * 上传文件
 * @param option 选项文档: https://uniapp.dcloud.net.cn/api/request/network-file.html
 * @param option.data 与FormData相同, 目的是兼容data的写法, 保持和web端一致
 * @example
 * // 上传
 * const res = await uploadFile({ url: 'https://xx', filePath: 'xx'});
 *
 * // 监听上传进度
 * const res = await uploadFile({ url: 'https://xx', filePath: 'xx'}, {
 *   onTaskReady: (task) =>
 *     task.onProgressUpdate((res) => {
 *       console.log('progress', res);
 *     }),
 * });
 *
 * // 解析上传结果
 * console.log('uploadFile ok', JSON.parse(res));
 */
export function uploadFile<T = string>(
  option: UniApp.UploadFileOption & {
    /** 与FormData相同, 目的是兼容data的写法, 保持和web端一致 */
    data?: UploadData;
  },
  config?: UploadConfig,
): Promise<T> {
  const hasResponseConfig = hasUploadResponseConfig(config);
  const formData = { ...option.data, ...option.formData };
  const capture = createUploadLog(getBaseToolsConfig().log, {
    url: option.url, header: option.header, data: formData, logExtra: config?.logExtra,
  }, option);

  const uploadApi = (
    uploadOption: UniApp.UploadFileOption & {
      success?: (response: T) => void;
      fail?: (error: UniApp.GeneralCallbackResult) => void;
    },
  ) => {
    capture.start();
    return uni.uploadFile({
      ...uploadOption,
      success(response) {
        capture.response(response.data, response.statusCode,
          (response as unknown as { header?: Record<string, unknown> }).header);
        try {
          const status = Number(response.statusCode);
          if (!(status >= 200 && status < 300) && !hasResponseConfig) {
            capture.networkError('http_failed');
            throw {
              errMsg: `uploadFile fail: HTTP ${status}`,
              statusCode: status,
              data: response.data,
            };
          }
          const data = transformUploadResponse<T>(response.data, config, capture.state);
          capture.finish(true);
          uploadOption.success?.(data);
        } catch (error) {
          capture.finish(false, error);
          uploadOption.fail?.(error as UniApp.GeneralCallbackResult);
        }
      },
      fail(error) {
        const code = error.errMsg === 'uploadFile:fail timeout' ? 'timeout' :
          error.errMsg === 'uploadFile:fail abort' ? 'aborted' : 'network_failed';
        capture.networkError(code);
        capture.finish(false, error);
        uploadOption.fail?.(error);
      },
    });
  };

  return enhanceUniApi<UniApp.UploadFileOption, T, UploadError, UniApp.UploadTask>(
    uploadApi,
    'uploadFile',
    { log: false },
  )(
    {
      ...option,
      formData,
    },
    {
      ...config,
      ...(hasResponseConfig
        ? {
            // 业务错误的提示与 request 保持一致；登录失效只跳转登录，不重复弹错误提示。
            toastError: (error: unknown) => resolveUploadToastError(error, config?.toastError),
          }
        : {}),
    },
  ).catch((error) => {
    if (error instanceof UploadBusinessError) {
      const rejected = Promise.reject(error.response as T);
      if (error.relogin) toLogin();
      return rejected;
    }
    return Promise.reject(error);
  });
}
