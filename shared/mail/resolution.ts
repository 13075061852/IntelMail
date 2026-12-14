import type { AppState, Customer } from "../domain.js";

/** Manual mail and synced messages can have the very same customer and version. */
export function pendingOutreach(state: AppState, customer: Customer) {
  const version = customer.drafts.at(-1)?.version;
  const possible = (state.sendRecords ?? []).filter(
    (r) =>
      r.customerId === customer.id &&
      !r.mailDraftId &&
      !r.mailboxSynced &&
      r.version === version &&
      !r.resolution &&
      (r.status === "uncertain" || r.status === "failed"),
  );
  // An earlier failed attempt may have the same draft version. The final
  // attempt is appended even when the transport fails before submission.
  return (
    possible.findLast((r) => r.status === customer.status) ??
    possible.find((r) => r.id === customer.messageId) ??
    possible.at(-1)
  );
}

/** Prefer an exact local submission over newer unrelated sent-mail imports. */
export function deliveryForCustomer(state: AppState, customer: Customer) {
  if (customer.status !== "sent" && customer.status !== "uncertain") return;
  const history = (state.sendRecords ?? []).filter(
    (r) =>
      r.customerId === customer.id &&
      !r.mailDraftId &&
      !r.mailboxSynced &&
      r.status === customer.status,
  );
  const version = customer.drafts.at(-1)?.version;
  return (
    history.find(
      (r) => r.id === customer.messageId && (!version || r.version === version),
    ) ?? history.findLast((r) => !version || r.version === version)
  );
}
