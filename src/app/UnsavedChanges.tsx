import { api } from "../bridge";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Dialog } from "../components/Dialog";

type Entry = { dirty: boolean; save: () => Promise<boolean> };
const entries = new Map<symbol, Entry>();
let prompt: ((next: () => void, retained?: string) => void) | undefined;

// React.Activity pauses effects while an editor is hidden, but its draft is
// still alive. Retain a marker until save, discard, or an explicit logout.
type WebEditor = "网站文章" | "网站商品";
const retainedEditors = new Set<WebEditor>();
export function useWebsiteDraft(editor: WebEditor, dirty: boolean) {
  useLayoutEffect(() => {
    if (dirty) retainedEditors.add(editor);
    else retainedEditors.delete(editor);
  }, [editor, dirty]);
}
export function clearWebsiteDraftMarkers() {
  retainedEditors.clear();
}
export function leaveWindowSafely(next: () => void) {
  if (retainedEditors.size) prompt?.(next, [...retainedEditors].join("、"));
  else navigateSafely(next);
}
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
let processingShortcut = false;
/** Only run registered local save actions. A focused form might instead send or publish. */
export async function saveCurrentEdits() {
  if (processingShortcut) return;
  const dirty = [...entries.values()].filter((entry) => entry.dirty);
  if (dirty.length !== 1) return;
  processingShortcut = true;
  try {
    await dirty[0].save();
  } finally {
    processingShortcut = false;
  }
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
  const [next, setNext] = useState<{ run: () => void; retained?: string }>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    void api.setWindowCloseGuard?.(true);
    const off = api.onWindowClose?.(() =>
      leaveWindowSafely(() => {
        void api.closeWindow?.();
      }),
    );
    return () => {
      off?.();
      void api.setWindowCloseGuard?.(false);
    };
  }, []);
  useEffect(() => {
    prompt = (run, retained) => setNext({ run, retained });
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
      {next.retained && (
        <p className="confirm-copy">
          {next.retained}
          有未保存的编辑或译文。请返回对应页面保存。继续操作将丢弃本窗口所有未保存内容，不会自动发布到网站。
        </p>
      )}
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
            // A failed navigation or installer must leave mounted forms protected.
            setNext(undefined);
            next.run();
          }}
        >
          放弃修改
        </button>
        {!next.retained && (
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
        )}
      </div>
    </Dialog>
  );
}
