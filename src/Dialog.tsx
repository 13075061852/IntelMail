import { useEffect, useId, useRef, type ReactNode } from "react";
import { api } from "./bridge";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
// Stacked dialogs must not release the dimmed title bar early.
let openDialogs = 0;
const dialogStack: symbol[] = [];
function markDialog(open: boolean) {
  openDialogs += open ? 1 : -1;
  void api.setWindowModal(openDialogs > 0);
}
export function Dialog({
  title,
  close,
  children,
  className = "",
  protectChanges = true,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  className?: string;
  protectChanges?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null),
    closeRef = useRef(close),
    titleId = useId(),
    token = useRef(Symbol()),
    dirty = useRef(false);
  const dismiss = () => {
    if (
      ref.current?.querySelector(
        'button:disabled[type="submit"],button.primary:disabled',
      )
    )
      return;
    if (
      protectChanges &&
      dirty.current &&
      !window.confirm("放弃未保存的修改？")
    )
      return;
    close();
  };
  closeRef.current = dismiss;
  useEffect(() => {
    markDialog(true);
    dialogStack.push(token.current);
    const previous = document.activeElement as HTMLElement;
    ref.current?.querySelector<HTMLElement>("input, textarea, button")?.focus();
    function key(event: KeyboardEvent) {
      if (dialogStack.at(-1) !== token.current) return;
      if (event.key === "Escape") {
        event.stopImmediatePropagation();
        event.preventDefault();
        closeRef.current();
      }
      if (event.key !== "Tab") return;
      const items = [
        ...(ref.current?.querySelectorAll<HTMLElement>(
          "button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),summary,a[href]",
        ) ?? []),
      ].filter((el) => el.getClientRects().length);
      const first = items[0],
        last = items.at(-1);
      if (!ref.current?.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      const index = dialogStack.indexOf(token.current);
      if (index >= 0) dialogStack.splice(index, 1);
      if (previous?.isConnected) previous.focus();
      markDialog(false);
    };
  }, []);
  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeRef.current();
      }}
    >
      <div
        ref={ref}
        onChangeCapture={() => {
          dirty.current = true;
        }}
        className={`dialog ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header>
          <h2 id={titleId}>{title}</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="关闭弹窗"
            onClick={() => closeRef.current()}
          >
            <X size={18} />
          </button>
        </header>
        {children}
      </div>
    </div>,
    document.body,
  );
}
