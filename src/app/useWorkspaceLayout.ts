import { useEffect, useRef, useState } from "react";
import { saveCurrentEdits } from "./UnsavedChanges";
/** The permanent detail pane only splits the screen when there is room for it. */
function useWindowWidth() {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return width;
}
export function useWorkspaceLayout(page: string) {
  const windowWidth = useWindowWidth();
  useEffect(() => {
    const width = Number(localStorage.getItem("intelmail.detailWidth"));
    if (width >= 32 && width <= 64)
      document.documentElement.style.setProperty("--detail-width", `${width}%`);
    const keyboard = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === "f") {
        const field = document.querySelector<HTMLInputElement>(
          'input[aria-label="搜索客户"]',
        );
        if (field) {
          e.preventDefault();
          field.focus();
          field.select();
        }
      }
      if (e.key.toLowerCase() === "s" && !e.shiftKey) {
        e.preventDefault();
        if (!e.repeat) void saveCurrentEdits();
      }
    };
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  }, []);
  // The detail pane header follows the list toolbar height, including wrapped rows.
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const element = toolbarRef.current;
    if (!element) return;
    const apply = () =>
      document.documentElement.style.setProperty(
        "--list-toolbar-h",
        `${element.offsetHeight}px`,
      );
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(element);
    return () => observer.disconnect();
  }, [page, windowWidth]);
  return { windowWidth, toolbarRef };
}
