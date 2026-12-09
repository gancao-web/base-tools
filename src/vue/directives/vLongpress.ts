import type { Directive } from 'vue';

type Binding = ((e: Event) => void) | { handler: (e: Event) => void; duration?: number };

const DURATION = 500; // 默认长按阈值
const bindings = new WeakMap<HTMLElement, {
  handler: (e: Event) => void;
  duration: number;
  clear: () => void;
  destroy: () => void;
}>();

function updateLongpress(el: HTMLElement, value: Binding) {
  const handler = typeof value === 'function' ? value : value?.handler;
  const duration = typeof value === 'object' ? (value?.duration ?? DURATION) : DURATION;
  const previous = bindings.get(el);
  if (typeof handler !== 'function') {
    previous?.destroy();
    bindings.delete(el);
    return;
  }
  if (previous) {
    if (previous.duration !== duration) previous.clear();
    previous.handler = handler;
    previous.duration = duration;
    return;
  }

  let timer: number | undefined;
  const clear = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const start = (event: Event) => {
    clear();
    timer = window.setTimeout(() => {
      timer = undefined;
      state.handler(event);
    }, state.duration);
  };
  const starts = ['mousedown', 'touchstart'];
  const stops = ['mouseup', 'mouseleave', 'touchend', 'touchcancel'];
  const state = {
    handler, duration, clear,
    destroy() {
      clear();
      starts.forEach((event) => el.removeEventListener(event, start));
      stops.forEach((event) => el.removeEventListener(event, clear));
    },
  };
  bindings.set(el, state);
  starts.forEach((event) => el.addEventListener(event, start, { passive: true }));
  stops.forEach((event) => el.addEventListener(event, clear, { passive: true }));
}

/**
 * 长按指令：按住超过 `duration` 毫秒触发回调，默认 `500` 毫秒。
 * @example
 * <button v-longpress="onLongpress" />
 * <button v-longpress="{ handler: onLongpress, duration: 800 }" />
 */
export const vLongpress: Directive<HTMLElement, Binding> = {
  mounted(el, binding) {
    updateLongpress(el, binding.value);
  },

  updated(el, binding) {
    updateLongpress(el, binding.value);
  },

  unmounted(el) {
    bindings.get(el)?.destroy();
    bindings.delete(el);
  },
};
