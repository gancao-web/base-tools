import { createLogSnapshot } from '../../shared/network/logSnapshot';
import { runRequestEffect } from '../../shared/network/requestLog';
import { getBaseToolsConfig, toast } from '../index';
import type { AppLogInfo } from '../index';
import type { ApiActionConfig, ApiTaskConfig } from '../../shared/network/action';

type UniCallbacks<Res, Err> = {
  success?: (res: Res) => void;
  fail?: (err: Err) => void;
  complete?: () => void;
};

type UniApi<Option, Res, Err> = (option: Option & UniCallbacks<Res, Err>) => void;

type OmitOption<T> = Omit<T, 'success' | 'fail' | 'complete'>;

/**
 * uni api 的调用配置
 */
export type UniApiConfig<Res = any, Err = any, Task = any> = ApiActionConfig<Res, Err> &
  ApiTaskConfig<Task>;

/**
 * 把 uni api 包装为 Promise 形式
 * @param uniApi uni api
 * @param apiName uni api 名称 (可选, 用于日志输出, 默认'enhanceUniApi')
 * @param options 包装器配置，log 默认 true；false 仅关闭包装器自身的日志。
 * @returns Promise 形式的 uni api (默认提示异常和输出日志,不显示进度条和操作成功)
 * @example
 * const promise = enhanceUniApi(uni.downloadFile, 'downloadFile');
 * await promise({ url: 'xx' }, {showLoading: '下载中', toastSuccess: '下载成功'});
 */
export function enhanceUniApi<Option, Res, Err, Task>(
  uniApi: UniApi<Option, Res, Err>,
  apiName?: string,
  options: { log?: boolean } = {},
) {
  return (option?: OmitOption<Option>, config: UniApiConfig<Res, Err, Task> = {}) => {
    const { showLoading = false, toastSuccess = false, toastError = true, logExtra } = config;

    const { log } = getBaseToolsConfig();
    const fname = apiName || 'enhanceUniApi'; // uniApi.name得到的值都是'promiseApi'，不如默认'enhanceUniApi'

    if (showLoading) {
      const title = typeof showLoading === 'string' ? showLoading : '';
      runRequestEffect(() => uni.showLoading({ title, mask: true }));
    }

    return new Promise<Res>((resolve, reject) => {
      let loadingHidden = false;
      let settled = false;

      const hideLoading = () => {
        if (!showLoading || loadingHidden) return;
        loadingHidden = true;
        runRequestEffect(() => uni.hideLoading());
      };

      const handleFail = (e: unknown) => {
        if (settled) return;
        settled = true;
        hideLoading();
        // 先确定 Promise 状态，避免自定义日志或 toastError 抛错后调用方一直等待。
        reject(e);
        if (log && options.log !== false)
          runRequestEffect(() =>
            log(
              'error',
              createLogSnapshot({ name: fname, status: 'fail', option, e, ...logExtra }),
            ),
          );

        runRequestEffect(() => {
          const msg = typeof toastError === 'function' ? toastError(e as Err) : toastError;
          if (msg)
            return toast(
              typeof msg === 'string'
                ? msg
                : `${fname} fail: ${e instanceof Error ? e.message : JSON.stringify(e)}`,
            );
        });
      };

      try {
        const task = uniApi({
          ...(option as Option),
          success(res) {
            if (settled) return;
            settled = true;
            hideLoading();
            resolve(res);

            // 日志、提示及其格式化回调均不改变业务结果。
            if (log && options.log !== false)
              runRequestEffect(() => {
                const logData: AppLogInfo = { name: fname, status: 'success', option, ...logExtra };
                logData.res = res;

                return log('info', createLogSnapshot(logData));
              });

            runRequestEffect(() => {
              const msg = typeof toastSuccess === 'function' ? toastSuccess(res) : toastSuccess;
              if (msg) return toast(msg);
            });
          },
          fail(e) {
            handleFail(e);
          },
        });

        if (config.onTaskReady && task) runRequestEffect(() => config.onTaskReady?.(task));
      } catch (e) {
        handleFail(e);
      }
    });
  };
}
