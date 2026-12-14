import type { AppState, Audit } from "./models.js";
import { plain } from "./state-edit.js";

function entry(action: string, detail: string, customerId?: string): Audit {
  return {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    action,
    detail,
    ...(customerId === undefined ? {} : { customerId }),
  };
}
export function log(
  state: AppState,
  action: string,
  detail: string,
  customerId?: string,
) {
  state.audit = [entry(action, detail, customerId), ...plain(state.audit)];
}
/** Preserve the same latest-first order without unshifting the entire log on every row. */
export function auditBatch() {
  const pending: Audit[] = [];
  return {
    record(action: string, detail: string, customerId?: string) {
      pending.push(entry(action, detail, customerId));
    },
    commit(state: AppState) {
      if (!pending.length) return;
      state.audit = [...pending.reverse(), ...plain(state.audit)];
      pending.length = 0;
    },
  };
}
