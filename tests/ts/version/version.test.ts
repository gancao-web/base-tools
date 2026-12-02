import { describe, expect, it } from 'vitest';
import { compareVersions, isVersion } from '../../../src/ts';

describe('isVersion', () => {
  it.each(['0', '1.2', '1.2.3.4', ' v1.2.3-rc.1+build.001 ', 'V1-01a'])('accepts %s', (value) => {
    expect(isVersion(value)).toBe(true);
  });

  it.each([null, 2, '', '1..2', '1.02', '1.2-rc.01', '1.2+', '^1.2.3'])('rejects %s', (value) => {
    expect(isVersion(value)).toBe(false);
  });
});

describe('compareVersions', () => {
  it.each([
    ['2.8.10', '2.8.9'],
    ['1.2.0.1', '1.2'],
    ['9007199254740993', '9007199254740992'],
    ['1.0.0-rc.10', '1.0.0-rc.2'],
    ['1.0.0-rc.9007199254740993', '1.0.0-rc.9007199254740992'],
    ['1.0.0-alpha.beta', '1.0.0-alpha.1'],
    ['1.0.0-alpha.1', '1.0.0-alpha'],
    ['1.0.0-alpha.a', '1.0.0-alpha.A'],
    ['1.0.0', '1.0.0-rc.1'],
  ])('orders %s above %s', (higher, lower) => {
    expect(compareVersions(higher, lower)).toBe(1);
    expect(compareVersions(lower, higher)).toBe(-1);
  });

  it('treats omitted numeric segments, version prefixes and build metadata as equivalent', () => {
    expect(compareVersions('v1.2+build.001', '1.2.0.0+other')).toBe(0);
    expect(compareVersions('1.2-rc.1+old', '1.2.0-rc.1+new')).toBe(0);
  });

  it('rejects invalid inputs instead of treating them as equal', () => {
    expect(() => compareVersions('1..2', '1.2')).toThrow(TypeError);
    expect(() => compareVersions('1.2', 'latest')).toThrow(TypeError);
  });
});
