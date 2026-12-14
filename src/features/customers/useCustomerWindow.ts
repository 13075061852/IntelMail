import { useCallback, useLayoutEffect, useRef, useState } from "react";

const rowHeight = 64;
const overscan = 8;

export function useCustomerWindow(count: number, listKey: string) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ top: 0, height: 720 });
  const pendingFocus = useRef<number | undefined>(undefined);
  const start = Math.max(
    0,
    Math.min(count, Math.floor(viewport.top / rowHeight) - overscan),
  );
  const end = Math.min(
    count,
    start + Math.ceil(viewport.height / rowHeight) + 2 * overscan + 1,
  );
  const measure = useCallback((target: HTMLDivElement) => {
    const top = target.scrollTop;
    const height = target.clientHeight;
    setViewport((previous) =>
      top === previous.top && height === previous.height
        ? previous
        : { top, height },
    );
  }, []);
  useLayoutEffect(() => {
    if (!element) return;
    element.scrollTop = 0;
    measure(element);
    const observer = new ResizeObserver(() => measure(element));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, listKey, measure]);
  const reveal = (index: number, focus = false) => {
    if (!element || index < 0 || index >= count) return;
    const header = element.querySelector("thead")?.offsetHeight ?? 0;
    const top = index * rowHeight;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (
      top + rowHeight + header >
      element.scrollTop + element.clientHeight
    )
      element.scrollTop = top + rowHeight + header - element.clientHeight;
    if (focus) {
      const row = element.querySelector<HTMLElement>(
        `[data-customer-index="${index}"]`,
      );
      if (row) row.focus({ preventScroll: true });
      else pendingFocus.current = index;
    }
    measure(element);
  };
  useLayoutEffect(() => {
    const index = pendingFocus.current;
    if (index === undefined || index < start || index >= end) return;
    element
      ?.querySelector<HTMLElement>(`[data-customer-index="${index}"]`)
      ?.focus({
        preventScroll: true,
      });
    pendingFocus.current = undefined;
  }, [element, start, end]);

  return {
    ref: setElement,
    ready: !!element,
    onScroll: (event: React.UIEvent<HTMLDivElement>) =>
      measure(event.currentTarget),
    reveal,
    start,
    end,
    before: start * rowHeight,
    after: (count - end) * rowHeight,
  };
}
