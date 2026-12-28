import { useEffect, useRef, useState, type ComponentType } from 'react';

/**
 * 防抖 props HOC：在 props 频繁变化时，延迟传递到内部组件，降低渲染频率。
 * @param delay 防抖延迟毫秒数（默认 300ms）
 * @param options.leading 是否在首次变化时立即更新（默认 false）
 * @param options.trailing 是否在延迟后更新（默认 true）
 * @example
 * // 输入联动场景：防抖减少渲染
 * const DebouncedSearch = withDebounce(300)(SearchBox);
 *
 * // 仅首次立即更新，后续走 trailing
 * const DebouncedList = withDebounce(500, { leading: true })(List);
 */
export function withDebounce(delay = 300, options: { leading?: boolean; trailing?: boolean } = {}) {
  const { leading = false, trailing = true } = options;

  return function <P extends JSX.IntrinsicAttributes>(Component: ComponentType<P>) {
    const Wrapped = (props: P) => {
      const [debouncedProps, setDebouncedProps] = useState<P>(props);
      const timerRef = useRef<number | null>(null);
      const previousProps = useRef(props);

      useEffect(() => {
        // 初次挂载已直接渲染 props，不占用首次变化的领先触发。
        if (previousProps.current === props) return;
        previousProps.current = props;
        const callLeading = leading && timerRef.current === null;
        // 取消上一次调度
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }

        // 领先触发：首次变化立即更新
        if (callLeading) {
          setDebouncedProps(props);
        }

        // 尾随触发：延迟后更新
        timerRef.current = window.setTimeout(() => {
          if (trailing) setDebouncedProps(props);
          timerRef.current = null;
        }, delay);
      }, [props, delay, leading, trailing]);

      useEffect(() => {
        // 清理
        return () => {
          if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
          }
        };
      }, []);

      return <Component {...debouncedProps} />;
    };

    type Named = { displayName?: string; name?: string };
    (Wrapped as Named).displayName =
      `WithDebounce(${(Component as Named).displayName || (Component as Named).name || 'Component'})`;
    return Wrapped;
  };
}
