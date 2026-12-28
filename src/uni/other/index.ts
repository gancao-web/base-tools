import { enhanceUniApi } from '../index';

/**
 * 打开另一个小程序
 * @example
 * await navigateToMiniProgram({ appId: 'wx1234567890' });
 */
export function navigateToMiniProgram(option: UniApp.NavigateToMiniProgramOptions) {
  return enhanceUniApi(uni.navigateToMiniProgram, 'navigateToMiniProgram')(option);
}

/**
 * 打开公众号主页
 * @example
 * await openOfficialAccountProfile({ username });
 */
export function openOfficialAccountProfile(option: UniApp.OpenOfficialAccountProfileOption) {
  return enhanceUniApi(uni.openOfficialAccountProfile, 'openOfficialAccountProfile')(option);
}

/**
 * 打开公众号文章
 * @example
 * await openOfficialAccountArticle({ url });
 */
export function openOfficialAccountArticle(option: UniApp.OpenOfficialAccountArticleOption) {
  return enhanceUniApi(uni.openOfficialAccountArticle, 'openOfficialAccountArticle')(option);
}

/**
 * 获取用户的当前设置
 * @example
 * const setting = await getSetting();
 */
export function getSetting(options?: UniApp.GetSettingOptions) {
  return enhanceUniApi(uni.getSetting, 'getSetting')(options);
}

/**
 * 获取登录凭证
 * @example
 * const { code } = await getAuthCode();
 */
export function getAuthCode(options?: UniApp.LoginOptions) {
  return enhanceUniApi(uni.login, 'login')(options);
}

/**
 * 消息订阅
 * @example
 * await requestSubscribeMessage(['xxxid']);
 */
export async function requestSubscribeMessage(ids: string | string[]) {
  if (!ids || !ids.length) {
    throw new Error('requestSubscribeMessage ids is empty');
  }

  const tmplIds = typeof ids === 'string' ? ids.split(',') : ids;

  const res = await enhanceUniApi(
    uni.requestSubscribeMessage,
    'requestSubscribeMessage',
  )({ tmplIds });
  const result = JSON.stringify(res);
  if (result.includes('accept')) {
    return result;
  } else {
    throw new Error('requestSubscribeMessage reject');
  }
}

/**
 * 判断权限是否开启 (若没有,则引导用户开启权限)
 * - 文档: https://uniapp.dcloud.net.cn/api/other/authorize.html#authorize
 * @param scope 权限范围
 * @param content 提示内容
 * @param option 用户拒绝授权后,引导弹窗的配置参数 (可设置弹窗的标题、按钮文字等)
 * @example
 * await authorize('scope.writePhotosAlbum', "请开启'添加到相册'的权限");
 * await authorize('scope.writePhotosAlbum', "请开启'添加到相册'的权限", { title: '提示', confirmText: '去开启' });
 */
export async function authorize(
  scope: keyof UniApp.GetSettingSuccessResult['authSetting'],
  content: string,
  option?: Omit<UniApp.ShowModalOptions, 'content'>,
) {
  const setting = await getSetting();

  // 已开启权限
  if (setting.authSetting[scope]) return;

  try {
    await enhanceUniApi(uni.authorize, 'authorize')({ scope }, { toastError: false });
    return;
  } catch {
    // 授权被拒绝后引导打开设置；等待返回结果，让同一次业务操作能够继续。
    const choice = await enhanceUniApi(uni.showModal, 'authorize.showModal')(
      { ...option, content },
      { toastError: false },
    );
    if (choice.confirm) {
      const settings = await enhanceUniApi(uni.openSetting, 'authorize.openSetting')(
        {},
        { toastError: false },
      );
      if (settings.authSetting[scope]) return;
    }
  }

  throw new Error('User not authorized, guided to enable permission');
}
