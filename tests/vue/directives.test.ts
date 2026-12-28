import { afterEach, describe, expect, it, vi } from 'vitest';
import { vLazy, vClickOutside, vLongpress } from '../../src/vue/directives';

type Lifecycle<El, Value> = {
  mounted(el: El, binding: { value: Value }): void;
  updated(el: El, binding: { value: Value; oldValue?: Value }): void;
  unmounted(el: El): void;
};

const lazy = vLazy as Lifecycle<HTMLImageElement, string>;
const outside = vClickOutside as Lifecycle<HTMLElement, (event: Event) => void>;
const longpress = vLongpress as Lifecycle<HTMLElement, {
  handler: (event: Event) => void; duration?: number;
}>;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('directive binding lifecycle', () => {
  it('preserves a running longpress when inline callback identities change', () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    const element = new EventTarget() as HTMLElement;
    const first = vi.fn();
    const latest = vi.fn();
    longpress.mounted(element, { value: { handler: first, duration: 500 } });
    element.dispatchEvent(new Event('mousedown'));
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(100);
      longpress.updated(element, { value: { handler: () => latest(), duration: 500 } });
    }
    expect(latest).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledOnce();
    longpress.unmounted(element);
  });

  it('loads an asynchronously assigned image and ignores old observer callbacks', () => {
    const observers: Observer[] = [];
    class Observer {
      disconnect = vi.fn();
      observe = vi.fn();
      constructor(readonly callback: IntersectionObserverCallback) { observers.push(this); }
      enter() {
        this.callback([{ isIntersecting: true }] as IntersectionObserverEntry[],
          this as unknown as IntersectionObserver);
      }
    }
    vi.stubGlobal('IntersectionObserver', Observer);
    const image = { src: '', removeAttribute() { image.src = ''; } };
    const element = image as unknown as HTMLImageElement;
    lazy.mounted(element, { value: '' });
    lazy.updated(element, { value: 'old.png', oldValue: '' });
    lazy.updated(element, { value: 'new.png', oldValue: 'old.png' });
    expect(observers[0].disconnect).toHaveBeenCalledOnce();
    observers[0].enter();
    expect(element.src).toBe('');
    observers[1].enter();
    expect(element.src).toBe('new.png');
    lazy.updated(element, { value: '', oldValue: 'new.png' });
    expect(element.src).toBe('');
    lazy.updated(element, { value: 'later.png', oldValue: '' });
    lazy.unmounted(element);
    observers[2].enter();
    expect(element.src).toBe('');
  });

  it('uses the current outside callback and removes the listener on unmount', () => {
    const document = new EventTarget();
    vi.stubGlobal('document', document);
    const element = { contains: () => false } as unknown as HTMLElement;
    const first = vi.fn();
    const second = vi.fn();
    outside.mounted(element, { value: first });
    document.dispatchEvent(new Event('click'));
    outside.updated(element, { value: second, oldValue: first });
    document.dispatchEvent(new Event('click'));
    outside.unmounted(element);
    document.dispatchEvent(new Event('click'));
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
  });

  it('updates longpress options, cancels old timers and removes event listeners', () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    const element = new EventTarget() as HTMLElement;
    const first = vi.fn();
    const second = vi.fn();
    const value = { handler: first, duration: 500 };
    longpress.mounted(element, { value });
    element.dispatchEvent(new Event('mousedown'));
    value.handler = second;
    value.duration = 100;
    longpress.updated(element, { value, oldValue: value });
    vi.advanceTimersByTime(500);
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    element.dispatchEvent(new Event('mousedown'));
    vi.advanceTimersByTime(100);
    expect(second).toHaveBeenCalledOnce();
    element.dispatchEvent(new Event('mousedown'));
    longpress.unmounted(element);
    element.dispatchEvent(new Event('mousedown'));
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(500);
    expect(second).toHaveBeenCalledOnce();
  });
});
