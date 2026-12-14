import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { Check, ChevronDown } from "lucide-react";
import "./select.css";

export type SelectOption = {
  value: string;
  label: string;
  disabled?: boolean;
  unreadCount?: number;
};

type Props = {
  options: SelectOption[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  name?: string;
  ariaLabel?: string;
  disabled?: boolean;
  /** Lets a compact trigger open a readable options menu. */
  menuMinWidth?: number;
  className?: string;
};

const MENU_MAX = 264;

/**
 * App-styled replacement for the native select. The popup is positioned with
 * fixed coordinates so it is never clipped by a scrolling form or dialog.
 */
export function Select({
  options,
  value: controlled,
  defaultValue,
  onChange,
  name,
  ariaLabel,
  disabled,
  menuMinWidth,
  className,
}: Props) {
  const [inner, setInner] = useState(
    () => defaultValue ?? options[0]?.value ?? "",
  );
  const value = controlled ?? inner;
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<CSSProperties>({});
  const [active, setActive] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const listId = useId();
  const current = options.find((option) => option.value === value);
  const unreadBadge = (count?: number) =>
    count ? (
      <span className="select-unread" aria-label={`${count} 封未读`}>
        {count}
      </span>
    ) : null;

  function place() {
    const element = trigger.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 8;
    const above = rect.top - 8;
    const up = below < Math.min(MENU_MAX, 160) && above > below;
    const width = Math.min(
      Math.max(rect.width, menuMinWidth ?? 0),
      window.innerWidth - 16,
    );
    setStyle({
      left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      width,
      maxHeight: Math.min(MENU_MAX, Math.max(96, up ? above : below)),
      ...(up
        ? { bottom: window.innerHeight - rect.top + 4 }
        : { top: rect.bottom + 4 }),
    });
  }

  function commit(next: string) {
    if (controlled === undefined) setInner(next);
    setOpen(false);
    trigger.current?.focus();
    if (next !== value) {
      onChange?.(next);
      requestAnimationFrame(() =>
        trigger.current
          ?.closest("form")
          ?.dispatchEvent(new Event("change", { bubbles: true })),
      );
    }
  }

  function openMenu() {
    if (disabled) return;
    const index = options.findIndex((option) => option.value === value);
    setActive(index < 0 ? 0 : index);
    place();
    setOpen(true);
  }

  function move(step: number) {
    if (!options.length) return;
    let index = active;
    for (let count = 0; count < options.length; count++) {
      index = (index + step + options.length) % options.length;
      if (!options[index].disabled) break;
    }
    setActive(index);
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "Escape") {
      if (open) {
        event.preventDefault();
        event.stopPropagation();
      }
      setOpen(false);
      return;
    }
    if (event.key === "Tab") {
      setOpen(false);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        openMenu();
        return;
      }
      move(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      if (!open) return;
      event.preventDefault();
      setActive(event.key === "Home" ? 0 : options.length - 1);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!open) {
        openMenu();
        return;
      }
      const option = options[active];
      if (option && !option.disabled) commit(option.value);
    }
  }

  useEffect(() => {
    if (!open) return;
    const list = menu.current;
    const option = list?.children[active];
    if (!list || !option) return;
    const bounds = list.getBoundingClientRect();
    const row = option.getBoundingClientRect();
    const top = bounds.top + list.clientTop;
    const bottom = top + list.clientHeight;
    if (row.top < top) list.scrollTop += row.top - top;
    else if (row.bottom > bottom) list.scrollTop += row.bottom - bottom;
  }, [open, active]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (trigger.current?.contains(target) || menu.current?.contains(target))
        return;
      setOpen(false);
    };
    const onReflow = () => place();
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", onReflow);
    window.addEventListener("scroll", onReflow, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", onReflow);
      window.removeEventListener("scroll", onReflow, true);
    };
  }, [open]);

  return (
    <div className={`select ${className ?? ""}`.trim()}>
      {name && <input type="hidden" name={name} value={value} />}
      <button
        type="button"
        ref={trigger}
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        className="select-trigger"
        disabled={disabled}
        onClick={(event) => {
          // A wrapping <label> would forward the click back into the trigger.
          event.preventDefault();
          if (open) setOpen(false);
          else openMenu();
        }}
        onKeyDown={onKeyDown}
      >
        <span className={current ? "select-value" : "select-value muted"}>
          {current?.label ?? "请选择"}
        </span>
        {unreadBadge(current?.unreadCount)}
        <ChevronDown size={15} className="select-chevron" aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={menu}
          id={listId}
          role="listbox"
          aria-label={ariaLabel}
          className="select-menu"
          style={style}
        >
          {options.map((option, index) => (
            <div
              key={option.value}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={option.value === value}
              aria-disabled={option.disabled || undefined}
              className={[
                "select-option",
                option.value === value ? "selected" : "",
                index === active ? "active" : "",
                option.disabled ? "disabled" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              onPointerEnter={() => !option.disabled && setActive(index)}
              onClick={(event) => {
                event.preventDefault();
                if (!option.disabled) commit(option.value);
              }}
            >
              <span>{option.label}</span>
              {unreadBadge(option.unreadCount)}
              {option.value === value && (
                <Check size={14} aria-hidden="true" className="select-check" />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
