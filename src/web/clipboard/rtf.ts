type RtfState = {
  skip: boolean;
  hidden: boolean;
  unicodeFallback: number;
  codePage: string;
  unicodeAlternative?: boolean;
};

const skippedDestinations = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'filetbl',
  'header', 'headerl', 'headerr', 'headerf', 'footer', 'footerl', 'footerr', 'footerf',
  'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'datastore', 'themedata',
  'colorschememapping', 'xmlnstbl', 'nonshppict', 'shppict', 'fldinst', 'annotation',
]);

const textControls: Record<string, string> = {
  par: '\n', line: '\n', page: '\n', sect: '\n', tab: '\t',
  cell: '\t', row: '\n', nestcell: '\t', nestrow: '\n',
  emdash: '—', endash: '–', bullet: '•', lquote: '‘', rquote: '’',
  ldblquote: '“', rdblquote: '”', emspace: '\u2003', enspace: '\u2002', qmspace: '\u2005',
};

function codePageLabel(codePage: number) {
  const labels: Record<number, string> = {
    65001: 'utf-8', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5',
    10000: 'macintosh',
  };
  return labels[codePage] || `windows-${codePage}`;
}

/** Extract visible text from RTF groups, Unicode escapes and common ANSI code pages. */
export function rtfToText(rtf: string): string {
  const source = rtf.trim();
  if (!/^\{\\rtf\d+\b/.test(source)) return rtf;
  const stack: RtfState[] = [];
  const output: string[] = [];
  let state: RtfState = {
    skip: false, hidden: false, unicodeFallback: 1,
    codePage: 'windows-1252',
  };
  let fallback = 0;
  let index = 0;
  const emit = (text: string) => {
    if (fallback > 0) { fallback--; return; }
    if (!state.skip && !state.hidden) output.push(text);
  };

  while (index < source.length) {
    const char = source[index++];
    if (char === '{') {
      stack.push(state);
      state = { ...state };
      fallback = 0;
      continue;
    }
    if (char === '}') {
      const parent = stack.pop();
      if (!parent) throw new Error('Invalid RTF group');
      state = parent;
      fallback = 0;
      continue;
    }
    if (char === '\r' || char === '\n') continue;
    if (char !== '\\') { emit(char); continue; }

    const symbol = source[index++];
    if (symbol === '\\' || symbol === '{' || symbol === '}') { emit(symbol); continue; }
    if (symbol === '*') { state.skip = true; continue; }
    if (symbol === '~') { emit('\u00a0'); continue; }
    if (symbol === '_') { emit('\u2011'); continue; }
    if (symbol === '-') { emit('\u00ad'); continue; }
    if (symbol === '\r' || symbol === '\n') {
      if (symbol === '\r' && source[index] === '\n') index++;
      emit('\n');
      continue;
    }
    if (symbol === "'") {
      const bytes: number[] = [];
      do {
        const hex = source.slice(index, index + 2);
        if (!/^[0-9a-f]{2}$/i.test(hex)) throw new Error('Invalid RTF byte escape');
        index += 2;
        if (fallback > 0) fallback--;
        else bytes.push(parseInt(hex, 16));
        // Source line wrapping is not a text boundary or a Unicode fallback character.
        while (source[index] === '\r' || source[index] === '\n') index++;
        if (source.slice(index, index + 2) !== "\\'") break;
        index += 2;
      } while (index < source.length);
      if (bytes.length && !state.skip && !state.hidden) {
        // Unsupported encodings and malformed bytes reject instead of silently corrupting text.
        output.push(new TextDecoder(state.codePage, { fatal: true }).decode(new Uint8Array(bytes)));
      }
      continue;
    }
    if (!symbol || !/[a-z]/i.test(symbol)) continue;
    let word = symbol;
    while (index < source.length && /[a-z]/i.test(source[index])) word += source[index++];
    let number = '';
    if (source[index] === '-' && /\d/.test(source[index + 1] || '')) number += source[index++];
    while (index < source.length && /\d/.test(source[index])) number += source[index++];
    const value = number ? Number(number) : undefined;
    if (source[index] === ' ') index++;

    if (word === 'bin' && value !== undefined) {
      if (!Number.isSafeInteger(value) || value < 0 || index + value > source.length)
        throw new Error('Invalid RTF binary length');
      index += value;
      if (fallback > 0) fallback--;
    } else if (skippedDestinations.has(word)) {
      state.skip = true;
    } else if (word === 'upr') {
      state.unicodeAlternative = state.skip;
      state.skip = true;
    } else if (word === 'ud' && state.unicodeAlternative !== undefined) {
      state.skip = state.unicodeAlternative;
    } else if (word === 'ansicpg' && value !== undefined) {
      state.codePage = codePageLabel(value);
    } else if (word === 'uc' && value !== undefined) {
      if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid RTF fallback count');
      state.unicodeFallback = value;
    } else if (word === 'u' && value !== undefined) {
      if (!Number.isInteger(value) || value < -32768 || value > 65535)
        throw new Error('Invalid RTF Unicode escape');
      if (!state.skip && !state.hidden) output.push(String.fromCharCode(value & 0xffff));
      fallback = state.unicodeFallback;
    } else if (word === 'plain') {
      state.hidden = false;
    } else if (word === 'v') {
      state.hidden = value !== 0;
    } else if (Object.prototype.hasOwnProperty.call(textControls, word)) {
      emit(textControls[word]);
    } else if (fallback > 0) {
      fallback--;
    }
  }
  if (stack.length) throw new Error('Invalid RTF group');
  return output.join('');
}
