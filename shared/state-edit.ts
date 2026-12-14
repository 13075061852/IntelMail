import { current, Immer, isDraft, type Draft } from "immer";
import type { AppState } from "./domain.js";

// State snapshots are shared between SQLite and the renderer feed. Only paths
// changed by a transaction are copied. The store owns its published copies.
const workspace = new Immer({ autoFreeze: false });
export function plain<T>(value: T): T {
  return isDraft(value) ? current<T>(value as Draft<T>) : value;
}
export function cloneValue<T>(value: T): T {
  return structuredClone(plain(value));
}
export function editWorkspace(base: AppState, work: (draft: AppState) => void) {
  return workspace.produce(plain(base), (draft) => {
    work(draft);
  });
}

/** Locate a row without creating an Immer proxy for every item in a long list. */
export function findRow<T>(
  rows: T[],
  test: (item: T) => boolean,
): T | undefined {
  const index = plain(rows).findIndex(test);
  return index < 0 ? undefined : rows[index];
}
