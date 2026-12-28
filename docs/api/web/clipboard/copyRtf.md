# copyRtf

复制 RTF 富文本到剪贴板（移动端与 PC）  
同时写入 `text/plain`，增强与 Office/富文本编辑器的兼容性。

纯文本支持常用 RTF 分组、Unicode 转义，以及 `ansicpg` 声明的代码页中的连续十六进制字节转义，并忽略字体表、图片等非正文内容。不支持 RTF 写入时会复制解析后的纯文本；无法解码的字节或检测到的格式错误会使 Promise 拒绝。此函数不提供完整的 RTF 文档解析，不处理字体级编码切换和旧式 Mac/PC 字符集。

## 示例

```ts
import { copyRtf } from '@base-web-kits/base-tools-web';

await copyRtf('{\\rtf1\\ansi Hello \\b World}');
```

## 版本

- 1.0.0 新增
