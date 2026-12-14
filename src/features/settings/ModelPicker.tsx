import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";
import type { ModelInfo } from "../../../shared/auth";
import "./model-picker.css";

export function ModelPicker({
  models,
  value,
  onChange,
  disabled,
}: {
  models: ModelInfo[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [position, setPosition] = useState<{
    left: number;
    top?: number;
    bottom?: number;
    width: number;
    maxHeight: number;
  }>({ left: 0, top: 0, width: 360, maxHeight: 300 });
  const trigger = useRef<HTMLButtonElement>(null),
    popup = useRef<HTMLDivElement>(null),
    search = useRef<HTMLInputElement>(null);
  const listId = useId();
  const matches = models.filter((model) =>
    `${model.id} ${model.name}`
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const selected = models.find((model) => model.id === value);
  function close(restoreFocus = false) {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }
  function choose(id: string) {
    onChange(id);
    requestAnimationFrame(() =>
      trigger.current
        ?.closest("form")
        ?.dispatchEvent(new Event("change", { bubbles: true })),
    );
    close(true);
  }
  function show(last = false) {
    if (disabled || models.length === 0) return;
    // Opening always starts with the whole catalog, not the current model as a filter.
    setQuery("");
    setActiveIndex(
      last
        ? models.length - 1
        : Math.max(
            0,
            models.findIndex((model) => model.id === value),
          ),
    );
    setOpen(true);
  }
  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(Math.max(rect.width, 390), window.innerWidth - 24);
      const below = window.innerHeight - rect.bottom - 16;
      const above = rect.top - 16;
      const upwards = below < 260 && above > below;
      const height = Math.min(370, upwards ? above : below);
      setPosition({
        left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
        top: upwards ? undefined : rect.bottom + 6,
        bottom: upwards ? window.innerHeight - rect.top + 6 : undefined,
        width,
        maxHeight: Math.max(100, height),
      });
    }
    place();
    search.current?.focus();
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        !popup.current?.contains(target) &&
        !trigger.current?.contains(target)
      )
        close();
    };
    const scroll = (event: Event) => {
      if (popup.current?.contains(event.target as Node)) return;
      place();
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", scroll, true);
    document.addEventListener("pointerdown", outside);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", scroll, true);
      document.removeEventListener("pointerdown", outside);
    };
  }, [open]);
  useEffect(() => {
    if (open)
      popup.current
        ?.querySelector(`[data-index="${activeIndex}"]`)
        ?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);
  useEffect(() => {
    setOpen(false);
  }, [models[0]?.provider, disabled]);
  return (
    <div className="model-picker">
      <input type="hidden" name="model" value={value} />
      <button
        ref={trigger}
        type="button"
        className="model-picker-trigger"
        role="combobox"
        aria-label="模型 ID"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        title={selected ? `${selected.name} · ${selected.id}` : value}
        disabled={disabled || !models.length}
        onClick={() => (open ? close() : show())}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            show(event.key === "ArrowUp");
          }
        }}
      >
        <span>{selected?.id || value || "暂无可选模型"}</span>
        <ChevronDown size={14} />
      </button>
      {open &&
        createPortal(
          <div
            ref={popup}
            className="model-picker-popup"
            style={position}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                close(true);
              } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((index) =>
                  matches.length
                    ? (index +
                        (event.key === "ArrowDown" ? 1 : -1) +
                        matches.length) %
                      matches.length
                    : 0,
                );
              } else if (event.key === "Enter") {
                event.preventDefault();
                event.stopPropagation();
                if (matches[activeIndex]) choose(matches[activeIndex].id);
              } else if (event.key === "Tab") {
                event.preventDefault();
                close(true);
                if (!event.shiftKey) {
                  const controls = [
                    ...(trigger.current?.form?.querySelectorAll<HTMLElement>(
                      'button:not(:disabled),input:not([type="hidden"]):not(:disabled),select:not(:disabled),textarea:not(:disabled)',
                    ) ?? []),
                  ];
                  const next = controls[controls.indexOf(trigger.current!) + 1];
                  next?.focus();
                }
              }
            }}
          >
            <div className="model-picker-search">
              <Search size={15} />
              <input
                ref={search}
                type="search"
                aria-label="搜索模型"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={
                  matches[activeIndex] ? `${listId}-${activeIndex}` : undefined
                }
                placeholder="搜索模型名称或 ID…"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                }}
              />
              <span>{matches.length}</span>
            </div>
            <div
              role="listbox"
              id={listId}
              aria-label="可用模型"
              className="model-picker-options"
            >
              {matches.map((model, index) => (
                <button
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={model.id === value}
                  id={`${listId}-${index}`}
                  data-index={index}
                  className={activeIndex === index ? "highlighted" : ""}
                  key={`${model.provider}/${model.id}`}
                  onPointerMove={() => setActiveIndex(index)}
                  onClick={() => choose(model.id)}
                >
                  <span>
                    <strong>{model.name}</strong>
                    <small>{model.id}</small>
                  </span>
                  {model.id === value && <Check size={15} />}
                </button>
              ))}
              {matches.length === 0 && (
                <div className="model-picker-empty">没有匹配的模型</div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
