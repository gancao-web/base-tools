import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyBlob, copyRtf, copyTable, copyUrl } from '../../../src/web/clipboard';

class ClipboardItemMock {
  constructor(readonly data: Record<string, Blob>) {}
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('clipboard MIME compatibility', () => {
  it.each(['\r', '\n', '\r\n'])('ignores source wrapping between RTF bytes: %j', async (newline) => {
    const write = vi.fn(async (_items: ClipboardItemMock[]) => {});
    vi.stubGlobal('navigator', { clipboard: { write } });
    vi.stubGlobal('ClipboardItem', ClipboardItemMock);
    const bytes = ["\\'c4", "\\'e3", "\\'ba", "\\'c3"].join(newline);
    await copyRtf(`{\\rtf1\\ansi\\ansicpg936 ${bytes}}`);
    expect(await write.mock.calls[0][0][0].data['text/plain'].text()).toBe('你好');
  });

  it.each(['constructor', 'toString', 'valueOf', 'hasOwnProperty', 'unrecognized'])(
    'ignores unknown RTF control %s without reading inherited properties', async (word) => {
      const write = vi.fn(async (_items: ClipboardItemMock[]) => {});
      vi.stubGlobal('navigator', { clipboard: { write } });
      vi.stubGlobal('ClipboardItem', ClipboardItemMock);
      await copyRtf(`{\\rtf1 Before \\${word} After}`);
      expect(await write.mock.calls[0][0][0].data['text/plain'].text()).toBe('Before After');
    },
  );

  it.each([true, false])('keeps safe table formats when supports exists: %s', async (hasSupports) => {
    const write = vi.fn(async (_items: ClipboardItemMock[]) => {});
    vi.stubGlobal('navigator', { clipboard: { write } });
    vi.stubGlobal('ClipboardItem', hasSupports
      ? class extends ClipboardItemMock { static supports() { return false; } }
      : ClipboardItemMock);
    await copyTable([['name', 'score'], ['Alice', 95]]);
    const data = write.mock.calls[0][0][0].data;
    expect(Object.keys(data)).toEqual(['text/html', 'text/plain']);
    expect(await data['text/plain'].text()).toBe('name\tscore\nAlice\t95');
  });

  it('keeps supported optional formats', async () => {
    const write = vi.fn(async (_items: ClipboardItemMock[]) => {});
    vi.stubGlobal('navigator', { clipboard: { write } });
    vi.stubGlobal('ClipboardItem', class extends ClipboardItemMock {
      static supports(type: string) { return type === 'text/uri-list'; }
    });
    await copyUrl('https://example.com');
    expect(Object.keys(write.mock.calls[0][0][0].data)).toEqual(['text/uri-list', 'text/plain']);
  });

  it('preserves RTF text when optional formats are unavailable', async () => {
    const write = vi.fn(async (_items: ClipboardItemMock[]) => {});
    vi.stubGlobal('navigator', { clipboard: { write } });
    vi.stubGlobal('ClipboardItem', ClipboardItemMock);
    await copyRtf('{\\rtf1\\ansi Hello \\b World}');
    const data = write.mock.calls[0][0][0].data;
    expect(Object.keys(data)).toEqual(['text/plain']);
    expect(await data['text/plain'].text()).toBe('Hello World');
  });

  it.each([
    ['{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}\\f0 \\u20320?\\u22909?}', '你好'],
    ["{\\rtf1\\ansi\\ansicpg936 \\'c4\\'e3\\'ba\\'c3}", '你好'],
    ['{\\rtf1\\ansi{\\fonttbl{\\f1\\fcharset134 SimSun;}}\\f1 \\u20320?\\u22909?}', '你好'],
    ['{\\rtf1\\ansi\\uc2\\u20320??\\uc0\\u22909}', '你好'],
    ["{\\rtf1\\uc1\\u20320\\'3f\\u22909?}", '你好'],
    ['{\\rtf1\\u-10179?\\u-8704?}', '😀'],
    ['{\\rtf1 Hello{\\*\\unknown metadata} \\{World\\}\\tab \\\\path\\par Next}', 'Hello {World}\t\\path\nNext'],
    ['{\\rtf1{\\upr{ANSI}{\\*\\ud \\u20320?}}}', '你'],
    ['{\\rtf1 Visible{\\v hidden} text}', 'Visible text'],
    ['{\\rtf1\\v hidden\\plain Visible}', 'Visible'],
    ['{\\rtf1 A\\cell B\\cell\\row}', 'A\tB\t\n'],
    ['{\\rtf1{\\pict\\bin3 {}}}Text}', 'Text'],
  ])('extracts RTF visible text %s', async (rtf, plain) => {
    const write = vi.fn(async (_items: ClipboardItemMock[]) => {});
    vi.stubGlobal('navigator', { clipboard: { write } });
    vi.stubGlobal('ClipboardItem', ClipboardItemMock);
    await copyRtf(rtf);
    expect(await write.mock.calls[0][0][0].data['text/plain'].text()).toBe(plain);
  });

  it('uses parsed plain text when only writeText is available', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    vi.stubGlobal('ClipboardItem', undefined);
    await copyRtf('{\\rtf1\\u20320?\\u22909?}');
    expect(writeText).toHaveBeenCalledWith('你好');
  });

  it.each(['{\\rtf1\\u999999?}', '{\\rtf1{broken}', "{\\rtf1\\'zz}"])(
    'rejects malformed RTF without writing corrupted text: %s', async (rtf) => {
      const write = vi.fn();
      vi.stubGlobal('navigator', { clipboard: { write } });
      vi.stubGlobal('ClipboardItem', ClipboardItemMock);
      await expect(copyRtf(rtf)).rejects.toThrow('Invalid RTF');
      expect(write).not.toHaveBeenCalled();
    },
  );

  it('rejects an unsupported binary format without writing an empty item', async () => {
    const write = vi.fn();
    vi.stubGlobal('navigator', { clipboard: { write } });
    vi.stubGlobal('ClipboardItem', ClipboardItemMock);
    await expect(copyBlob(new Blob(['pdf'], { type: 'application/pdf' }))).rejects.toThrow(
      'Clipboard MIME type not supported',
    );
    expect(write).not.toHaveBeenCalled();
  });
});
