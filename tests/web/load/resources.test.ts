import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('resource loading lifecycle', () => {
  const elements: Array<{
    tag: string;
    src: string;
    href: string;
    onload?: () => void;
    onerror?: (error: unknown) => void;
  }> = [];

  beforeEach(() => {
    vi.resetModules();
    elements.length = 0;
    vi.stubGlobal('document', {
      baseURI: 'https://example.com/',
      createElement(tag: string) {
        const attributes = new Map<string, string>();
        const element = {
          tag, src: '', href: '', async: true,
          setAttribute: (key: string, value: string) => attributes.set(key, value),
          getAttribute: (key: string) => key === 'src' ? element.src : element.href,
          remove: () => elements.splice(elements.indexOf(element), 1),
        };
        return element;
      },
      querySelectorAll: (selector: string) =>
        elements.filter((element) => selector.startsWith(element.tag)),
      head: { appendChild: (element: typeof elements[number]) => elements.push(element) },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(['script', 'link'])('waits for concurrent %s loads to finish', async (tag) => {
    const { loadJs, loadCss } = await import('../../../src/web/network/download');
    const load = tag === 'script' ? loadJs : loadCss;
    const first = load('/resource');
    let ready = false;
    const second = load('https://example.com/resource').then(() => { ready = true; });
    await Promise.resolve();
    expect(ready).toBe(false);
    expect(elements).toHaveLength(1);
    elements[0].onload?.();
    await Promise.all([first, second]);
    await load('/resource');
    expect(elements).toHaveLength(1);
  });

  it.each(['script', 'link'])('shares %s failures and allows retry', async (tag) => {
    const { loadJs, loadCss } = await import('../../../src/web/network/download');
    const load = tag === 'script' ? loadJs : loadCss;
    const error = new Error('network');
    const first = expect(load('/retry')).rejects.toBe(error);
    const second = expect(load('/retry')).rejects.toBe(error);
    elements[0].onerror?.(error);
    await Promise.all([first, second]);
    expect(elements).toHaveLength(0);
    const retry = load('/retry');
    expect(elements).toHaveLength(1);
    elements[0].onload?.();
    await retry;
  });

  it('honors async false on dynamically created scripts', async () => {
    const { loadJs } = await import('../../../src/web/network/download');
    const loading = loadJs('/ordered', { async: false });
    expect(elements[0]).toHaveProperty('async', false);
    elements[0].onload?.();
    await loading;
  });
});
