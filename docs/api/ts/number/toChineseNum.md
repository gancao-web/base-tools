# toChineseNum

阿拉伯数字转中文整数（忽略小数；支持负数）。

绝对值须小于 `10^16`。`number` 入参的整数部分须为安全整数；更大的整数请使用字符串，以保留全部数字。非法或超出范围的输入返回空字符串。

## 示例

```ts
import { toChineseNum } from '@base-web-kits/base-tools-ts';
toChineseNum(123456); // "十二万三千四百五十六"
toChineseNum(-10008); // "负一万零八"
`第${toChineseNum(123)}条`; // "第一百二十三条"
```

## 版本

- 1.0.0 新增
