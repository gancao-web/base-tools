import { useCallback, useLayoutEffect, useState } from 'react';
import { useSize } from 'ahooks';

/**
 * 在元素尺寸、节点、组件布局、滚动或窗口尺寸变化时测量，返回回调 `ref` 和视口矩形。
 * @example
 * const [ref, rect] = useMeasure();
 * return <div ref={ref}>w:{rect.width} h:{rect.height}</div>
 */
export function useMeasure<T extends HTMLElement>() {
  const [rect, setRect] = useState({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  } as DOMRectReadOnly);

  const [node, setNode] = useState<T | null>(null);
  // 尺寸变化触发重渲染，统一在下面的布局 effect 中测量。
  useSize(node);

  const measure = useCallback(() => {
    if (!node) return;
    const r = node.getBoundingClientRect();

    const nextRect = {
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      left: r.left,
    } as DOMRectReadOnly;

    setRect((previous) =>
      (Object.keys(nextRect) as Array<keyof typeof nextRect>).every(
        (key) => previous[key] === nextRect[key],
      )
        ? previous
        : nextRect,
    );
  }, [node]);

  // 每次布局提交后复测，数值未变化时保留对象，避免循环更新。
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const view = node?.ownerDocument.defaultView;
    if (!view) return;
    view.addEventListener('scroll', measure, true);
    view.addEventListener('resize', measure);
    return () => {
      view.removeEventListener('scroll', measure, true);
      view.removeEventListener('resize', measure);
    };
  }, [node, measure]);

  return [setNode, rect] as const;
}
