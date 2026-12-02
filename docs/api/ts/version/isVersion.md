# isVersion

判断输入是否为 [compareVersions](./compareVersions) 接受的版本字符串。支持一段或多段点分隔的非负整数，可带 `v` 或 `V` 前缀、`-` 开头的预发布标识和 `+` 开头的构建元数据。首尾空白会被忽略。

数字版本段和纯数字预发布标识不能有多余前导零。预发布标识和构建元数据由点分隔，每段可包含 ASCII 字母、数字和连字符。

## 示例

```ts
import { isVersion } from '@base-web-kits/base-tools-ts';

isVersion('1.2'); // true
isVersion('v1.2.3.4-rc.1+build.001'); // true
isVersion('1.02'); // false
isVersion('1..2'); // false
isVersion(1.2); // false
```
