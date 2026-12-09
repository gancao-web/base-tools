import type { Directive } from 'vue';

const ioMap = new WeakMap<HTMLImageElement, IntersectionObserver>();

function observeImage(el: HTMLImageElement, src: string) {
  ioMap.get(el)?.disconnect();
  ioMap.delete(el);
  if (!src) return;
  if (typeof IntersectionObserver === 'undefined') {
    el.src = src;
    return;
  }
  const io = new IntersectionObserver((entries) => {
    // 已断开的观察器仍可能交付排队回调，不能覆盖新地址。
    if (ioMap.get(el) !== io || !entries.some((entry) => entry.isIntersecting)) return;
    el.src = src;
    io.disconnect();
    ioMap.delete(el);
  });
  ioMap.set(el, io);
  io.observe(el);
}

/**
 * 图片懒加载指令：进入视口后设置 `src`。
 * @example
 * <img v-lazy="imgUrl" />
 */
export const vLazy: Directive<HTMLImageElement, string> = {
  mounted(el, binding) {
    observeImage(el, binding.value);
  },

  updated(el, binding) {
    if (binding.value === binding.oldValue) return;
    observeImage(el, binding.value);
    if (!binding.value) el.removeAttribute('src');
  },

  unmounted(el) {
    const io = ioMap.get(el);
    if (io) {
      io.disconnect();
      ioMap.delete(el);
    }
  },
};
