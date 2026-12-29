import { isPlainObject } from 'es-toolkit';

/** 由请求参数推断 D，避免通用配置中的回调扩大 D 的类型。兼容 TS 4。 */
export type CacheKeyData<D> = [D][D extends unknown ? 0 : never];

function isCacheableRequestData(data: unknown) {
  return (
    data === null ||
    data === undefined ||
    typeof data === 'string' ||
    Array.isArray(data) ||
    isPlainObject(data) ||
    (typeof URLSearchParams !== 'undefined' && data instanceof URLSearchParams)
  );
}

/** Web 和 uni-app 各自维护一份响应缓存，重试沿用首次转换前的键。 */
export function createRequestCache() {
  const entries = new Map<string, { res: unknown; expire: number }>();

  return <C extends { url: string; method?: string; header: Record<string, unknown>; data?: unknown }>(
    ctx: C,
    cacheTime = 0,
    getCacheKey?: (ctx: C) => string | false,
  ) => {
    if (!(cacheTime > 0) || !isCacheableRequestData(ctx.data)) return;
    const { url, method, header, data } = ctx;
    // 只检查转换前声明的上传类型。转换后的传输格式不影响缓存读写。
    const multipart = Object.entries(header).some(
      ([name, value]) =>
        name.toLowerCase() === 'content-type' && String(value).toLowerCase().includes('multipart/form-data'),
    );
    if (multipart) return;

    let key: string;
    if (getCacheKey) {
      const custom = getCacheKey(ctx);
      if (typeof custom !== 'string') return;
      // 自定义键与默认键分开，避免同名误命中。
      key = `custom:${custom}`;
    } else {
      try {
        key =
          typeof URLSearchParams !== 'undefined' && data instanceof URLSearchParams
            ? JSON.stringify({ url, method, params: data.toString() })
            : JSON.stringify({ url, method, data });
      } catch {
        // 转换前的参数可能包含 BigInt 或循环引用，仍允许 transformRequest 处理。
        return;
      }
    }

    const cached = entries.get(key);
    if (cached && cached.expire > Date.now()) return { cached };
    if (cached) entries.delete(key);
    return {
      save(res: unknown) {
        entries.set(key, { res, expire: Date.now() + cacheTime });
      },
    };
  };
}
