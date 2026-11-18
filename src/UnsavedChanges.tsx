import { api } from "./bridge";
import { useEffect, useRef, useState } from "react";
import { Dialog } from "./Dialog";

type Entry = { dirty: boolean; save: () => Promise<boolean> };
const entries = new Map<symbol, Entry>();
let prompt: ((next: () => void) => void) | undefined;
export function navigateSafely(next: () => void) {
  if ([...entries.values()].some((entry) => entry.dirty)) prompt?.(next);
  else next();
}
export function useUnsaved(dirty: boolean, save: () => Promise<boolean>) {
  const id = useRef(Symbol());
  useEffect(() => {
    entries.set(id.current, { dirty, save });
    return () => {
      entries.delete(id.current);
    };
  }, [dirty, save]);
}
export function finishFormSave(form: HTMLFormElement, success: boolean) {
  form.dispatchEvent(new CustomEvent("saved", { detail: success }));
}
export function useDirtyForm(resetKey?: string) {
  const ref = useRef<HTMLFormElement>(null);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    const form = ref.current;
    if (!form) return;
    const serialize = () =>
      JSON.stringify(
        [...new FormData(form)].filter(([name]) => !/password/i.test(name)),
      );
    let baseline = serialize();
    setDirty(false);
    const change = () =>
      queueMicrotask(() => setDirty(serialize() !== baseline));
    const saved = (event: Event) => {
      if ((event as CustomEvent).detail) {
        baseline = serialize();
        setDirty(false);
      }
    };
    form.addEventListener("input", change);
    form.addEventListener("change", change);
    form.addEventListener("saved", saved);
    return () => {
      form.removeEventListener("input", change);
      form.removeEventListener("change", change);
      form.removeEventListener("saved", saved);
    };
  }, [resetKey]);
  useUnsaved(
    dirty,
    () =>
      new Promise<boolean>((resolve) => {
        const form = ref.current;
        if (!form || !form.reportValidity()) {
          resolve(false);
          return;
        }
        form.addEventListener(
          "saved",
          (e) => resolve(!!(e as CustomEvent).detail),
          { once: true },
        );
        form.requestSubmit();
      }),
  );
  return { ref, dirty };
}
export function UnsavedChanges() {
  const [next, setNext] = useState<{ run: () => void }>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    void api.setWindowCloseGuard?.(true);
    const off = api.onWindowClose?.(() =>
      navigateSafely(() => {
        void api.closeWindow?.();
      }),
    );
    return () => {
      off?.();
      void api.setWindowCloseGuard?.(false);
    };
  }, []);
  useEffect(() => {
    prompt = (run) => setNext({ run });
    return () => {
      prompt = undefined;
    };
  }, []);
  if (!next) return null;
  return (
    <Dialog
      title="有未保存的修改"
      close={() => {
        if (!saving) setNext(undefined);
      }}
    >
      <div className="dialog-footer">
        <button
          className="button"
          disabled={saving}
          onClick={() => setNext(undefined)}
        >
          继续编辑
        </button>
        <button
          className="button"
          disabled={saving}
          onClick={() => {
            entries.clear();
            setNext(undefined);
            next.run();
          }}
        >
          放弃修改
        </button>
        <button
          className="button primary"
          disabled={saving}
          onClick={async () => {
            setSaving(true);
            try {
              for (const entry of [...entries.values()])
                if (entry.dirty && !(await entry.save())) return;
              setNext(undefined);
              next.run();
            } finally {
              setSaving(false);
            }
          }}
        >
          {saving ? "保存中…" : "保存后离开"}
        </button>
      </div>
    </Dialog>
  );
}
