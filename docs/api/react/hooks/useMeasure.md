# useMeasure

在元素尺寸、节点、组件布局、滚动或窗口尺寸变化时测量，返回回调 `ref` 和视口矩形。纯 CSS 动画等没有触发上述变化的位移不会逐帧跟踪。

## 示例

```tsx
import { useMeasure } from '@base-web-kits/base-tools-react';

function Component() {
  const [ref, rect] = useMeasure();
  return (
    <div ref={ref}>
      w:{rect.width} h:{rect.height}
    </div>
  );
}
```

## 版本

- 1.0.0 新增
