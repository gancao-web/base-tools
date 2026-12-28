import type { Directive } from 'vue';

const bindings = new WeakMap<HTMLElement, {
  callback?: (e: Event) => void;
  listener: (e: Event) => void;
}>();

/**
 * 点击在元素外部的事件
 * @example
 * <div v-click-outside="onOutside" />
 */
export const vClickOutside: Directive<HTMLElement, (e: Event) => void> = {
  mounted(el, binding) {
    const state = {
      callback: typeof binding.value === 'function' ? binding.value : undefined,
      listener(e: Event) {
        const target = e.target as Node | null;
        if (target && !el.contains(target)) bindings.get(el)?.callback?.(e);
      },
    };
    bindings.set(el, state);

    if (typeof document !== 'undefined') {
      document.addEventListener('click', state.listener, true);
    }
  },

  updated(el, binding) {
    const state = bindings.get(el);
    if (state) state.callback = typeof binding.value === 'function' ? binding.value : undefined;
  },

  unmounted(el: HTMLElement) {
    const state = bindings.get(el);

    if (state && typeof document !== 'undefined') {
      document.removeEventListener('click', state.listener, true);
    }

    bindings.delete(el);
  },
};
