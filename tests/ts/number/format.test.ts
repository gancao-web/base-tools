import { describe, it, expect } from 'vitest';
import { formatFileSize, toChineseCurrency, toChineseNum } from '../../../src/ts';

describe('ts/number format - file size', () => {
  it('formats bytes with binary units', () => {
    expect(formatFileSize(0)).toBe('0B');
    expect(formatFileSize(0.5)).toBe('0.5B');
    expect(formatFileSize(1023)).toBe('1023B');
    expect(formatFileSize(1536)).toBe('1.5KB');
    expect(formatFileSize(1024 ** 3)).toBe('1GB');
    expect(formatFileSize(1024 ** 5)).toBe('1PB');
  });

  it('supports decimal units and precision', () => {
    expect(formatFileSize(1_500_000, { base: 1000 })).toBe('1.5MB');
    expect(formatFileSize(1536, { decimals: 0 })).toBe('2KB');
  });

  it('returns the configured fallback for invalid input', () => {
    expect(formatFileSize()).toBe('-');
    expect(formatFileSize(Number.NaN)).toBe('-');
    expect(formatFileSize(Number.POSITIVE_INFINITY)).toBe('-');
    expect(formatFileSize(-1, { fallback: '' })).toBe('');
  });
});

describe('ts/number format - Chinese number', () => {
  it('preserves digits beyond the Number safe integer limit when passed as strings', () => {
    expect(toChineseNum('9007199254740992')).toBe('九千零七兆一千九百九十二亿五千四百七十四万零九百九十二');
    expect(toChineseNum('9007199254740993')).toBe('九千零七兆一千九百九十二亿五千四百七十四万零九百九十三');
    expect(toChineseNum('-9007199254740993.9')).toBe('负九千零七兆一千九百九十二亿五千四百七十四万零九百九十三');
    expect(toChineseNum('9999999999999999')).toBe('九千九百九十九兆九千九百九十九亿九千九百九十九万九千九百九十九');
    expect(toChineseNum(Number.MAX_SAFE_INTEGER + 1)).toBe('');
    expect(toChineseNum('1e16')).toBe('');
  });

  it.each([Infinity, -Infinity, NaN, 'Infinity', '1e999', 'invalid', '1e16'])(
    'rejects non-finite or unsupported values %s', (value) => {
      expect(toChineseNum(value)).toBe('');
    },
  );

  it.each([
    [10008, '一万零八'], [-10008, '负一万零八'],
    [123456, '十二万三千四百五十六'], [12340056, '一千二百三十四万零五十六'],
    [100000001, '一亿零一'], [100010001, '一亿零一万零一'],
    [1001000, '一百万零一千'],
  ] as const)('formats sections in %s', (value, expected) => {
    expect(toChineseNum(value)).toBe(expected);
  });

  it('does not append zero for trailing zero digits', () => {
    expect(toChineseNum(10)).toBe('十');
    expect(toChineseNum(20)).toBe('二十');
    expect(toChineseNum(1000)).toBe('一千');
  });

  it('keeps zero between non-zero digits', () => {
    expect(toChineseNum(101)).toBe('一百零一');
  });
});

describe('ts/number format - currency upper', () => {
  it.each([
    [123456, '拾贰万叁仟肆佰伍拾陆元整'],
    [12340056, '壹仟贰佰叁拾肆万零伍拾陆元整'],
    [100000001, '壹亿零壹元整'],
    [100010001, '壹亿零壹万零壹元整'],
    ['1e16', ''],
  ] as const)('formats currency sections in %s', (value, expected) => {
    expect(toChineseCurrency(value)).toBe(expected);
  });

  it('basic integers', () => {
    expect(toChineseCurrency(0)).toBe('零元整');
    expect(toChineseCurrency(1)).toBe('壹元整');
    expect(toChineseCurrency(10)).toBe('拾元整');
    expect(toChineseCurrency(101)).toBe('壹佰零壹元整');
    expect(toChineseCurrency(1001000)).toBe('壹佰万零壹仟元整');
  });

  it('fraction default dp=2', () => {
    expect(toChineseCurrency(0.1)).toBe('零元壹角');
    expect(toChineseCurrency(0.01)).toBe('零元壹分');
    expect(toChineseCurrency(1001.01)).toBe('壹仟零壹元壹分');
  });

  it('precision 3 - 厘', () => {
    expect(toChineseCurrency('1234.567', { precision: 3 })).toBe('壹仟贰佰叁拾肆元伍角陆分柒厘');
  });

  it('rounding', () => {
    expect(toChineseCurrency('1.235', { precision: 2 })).toBe('壹元贰角肆分');
    expect(toChineseCurrency('1.234', { precision: 2 })).toBe('壹元贰角叁分');
  });

  it('negative', () => {
    expect(toChineseCurrency(-1.2)).toBe('负壹元贰角');
    expect(toChineseCurrency(-0.004)).toBe('零元整');
    expect(toChineseCurrency(-0.005)).toBe('负零元壹分');
  });
});
