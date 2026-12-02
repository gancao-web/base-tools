# compareVersions

比较两个版本的优先级。左侧版本较低、相等或较高时，依次返回 `-1`、`0`、`1`。任一参数格式无效时抛出 `TypeError`，可用 [isVersion](./isVersion) 预先校验。

- 数字段按数值从左到右比较，缺少的末尾段按 `0` 处理。
- 相同数字版本下，预发布版低于正式版。预发布标识按 [SemVer 优先级规则](https://semver.org/#spec-item-11) 排序。
- 版本前缀 `v` 或 `V`、构建元数据和首尾空白不影响优先级。

## 示例

```ts
import { compareVersions } from '@base-web-kits/base-tools-ts';

compareVersions('2.8.10', '2.8.9'); // 1，左边 > 右边
compareVersions('1.2.0.1', '1.2'); // 1，左边 > 右边
compareVersions('v1.2', '1.2.0'); // 0，左边 = 右边
compareVersions('1.2.3-rc.2', '1.2.3-rc.10'); // -1，左边 < 右边
compareVersions('1.2.3+build.1', '1.2.3+build.2'); // 0，左边 = 右边
```
