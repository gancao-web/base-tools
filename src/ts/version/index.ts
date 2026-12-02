type VersionOrder = -1 | 0 | 1;

const versionPattern =
  /^[vV]?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const leadingZeroPattern = /^0\d+$/;
const numericIdentifierPattern = /^\d+$/;

function parseVersion(value: unknown) {
  if (typeof value !== 'string') return null;
  const match = versionPattern.exec(value.trim());
  if (!match) return null;

  const core = match[1].split('.');
  const prerelease = match[2]?.split('.') ?? [];
  if (
    core.some((part) => leadingZeroPattern.test(part)) ||
    prerelease.some((part) => leadingZeroPattern.test(part))
  ) {
    return null;
  }
  return { core, prerelease };
}

function compareValues<T extends string | number>(left: T, right: T): VersionOrder {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function compareNumericIdentifiers(left: string, right: string): VersionOrder {
  // 先比较长度，避免超出 Number 安全整数范围时丢失精度。
  return compareValues(left.length, right.length) || compareValues(left, right);
}

function comparePrerelease(left: string[], right: string[]): VersionOrder {
  // 同一数字版本下，正式版的优先级高于预发布版。
  if (!left.length || !right.length) return compareValues(right.length, left.length);

  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const leftPart = left[index];
    const rightPart = right[index];
    const leftIsNumeric = numericIdentifierPattern.test(leftPart);
    const rightIsNumeric = numericIdentifierPattern.test(rightPart);
    if (leftIsNumeric !== rightIsNumeric) return leftIsNumeric ? -1 : 1;

    const order = leftIsNumeric
      ? compareNumericIdentifiers(leftPart, rightPart)
      : compareValues(leftPart, rightPart);
    if (order !== 0) return order;
  }

  return compareValues(left.length, right.length);
}

/**
 * 校验版本字符串。支持任意段点分隔的非负整数、可选的 v/V 前缀、预发布标识和构建元数据。
 * 首尾空白会被忽略。数字版本段和纯数字预发布标识不能有多余的前导零。
 * @example
 * isVersion('1.2'); // true
 * isVersion('v1.2.3-rc.1+build.001'); // true
 * isVersion('1.02'); // false
 */
export function isVersion(value: unknown): value is string {
  return parseVersion(value) !== null;
}

/**
 * 比较版本优先级。数字段逐段比较，缺少的末尾数字段按 0 处理。
 * 预发布标识按 SemVer 优先级规则比较，构建元数据不参与排序。
 * @returns 左侧版本较低、相等或较高时，分别返回 -1、0、1。
 * @throws {TypeError} 任一输入不符合 isVersion 的规则。
 * @example
 * compareVersions('2.8.10', '2.8.9'); // 1，左边 > 右边
 * compareVersions('1.2', '1.2.0'); // 0，左边 = 右边
 * compareVersions('1.2.3-rc.1', '1.2.3'); // -1，左边 < 右边
 */
export function compareVersions(left: string, right: string): VersionOrder {
  const leftVersion = parseVersion(left);
  if (!leftVersion) throw new TypeError('Invalid left version');
  const rightVersion = parseVersion(right);
  if (!rightVersion) throw new TypeError('Invalid right version');

  const { core: leftCore } = leftVersion;
  const { core: rightCore } = rightVersion;
  for (let index = 0; index < Math.max(leftCore.length, rightCore.length); index++) {
    const order = compareNumericIdentifiers(leftCore[index] ?? '0', rightCore[index] ?? '0');
    if (order !== 0) return order;
  }

  return comparePrerelease(leftVersion.prerelease, rightVersion.prerelease);
}
