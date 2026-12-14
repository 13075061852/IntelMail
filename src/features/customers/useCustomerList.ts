import { useDeferredValue, useMemo } from "react";
import { latest, type Customer } from "../../../shared/domain";
import { canDeleteCustomer } from "../../../shared/customers/review";
const emptyCustomers: Customer[] = [];
const customerSearchCache = new WeakMap<Customer, string>();
function customerSearchText(c: Customer) {
  let text = customerSearchCache.get(c);
  if (text === undefined) {
    text =
      `${c.name} ${c.email} ${c.website} ${c.contact} ${c.country} ${c.industry} ${c.senderAccount ?? ""} ${latest(c)?.subject ?? ""} ${c.workflow?.tags.join(" ") ?? ""} ${JSON.stringify(c.sourceRows ?? [])}`.toLowerCase();
    customerSearchCache.set(c, text);
  }
  return text;
}
type ListOptions = {
  customers?: Customer[];
  page: string;
  query: string;
  filter: string;
  queueSenderFilter: string;
  selected: ReadonlySet<string>;
  writingIds: ReadonlySet<string>;
};
export function useCustomerList({
  customers,
  page,
  query,
  filter,
  queueSenderFilter,
  selected,
  writingIds,
}: ListOptions) {
  const all = customers ?? emptyCustomers;
  const deferredQuery = useDeferredValue(query.trim().toLowerCase());
  const reviewCount = useMemo(
    () => all.filter((c) => c.status === "review").length,
    [all],
  );
  const base = useMemo(() => {
    if (page === "review")
      return all.filter((c) => ["review", "approved"].includes(c.status));
    if (page === "queue")
      return all.filter((c) =>
        ["queued", "sending", "sent", "failed", "uncertain"].includes(c.status),
      );
    return all;
  }, [all, page]);
  const rows = useMemo(
    () =>
      base.filter(
        (c) =>
          (filter === "all" || c.status === filter) &&
          (page !== "queue" ||
            queueSenderFilter === "all" ||
            (queueSenderFilter === "unassigned"
              ? !c.senderAccount
              : c.senderAccount?.trim().toLowerCase() === queueSenderFilter)) &&
          (!deferredQuery || customerSearchText(c).includes(deferredQuery)),
      ),
    [base, deferredQuery, filter, page, queueSenderFilter],
  );
  const actions = useMemo(() => {
    const chosen = selected.size
      ? all.filter((c) => selected.has(c.id))
      : emptyCustomers;
    const generateIds = chosen
      .filter(
        (c) =>
          !c.blocked &&
          !writingIds.has(c.id) &&
          !["queued", "sending", "sent", "uncertain"].includes(c.status),
      )
      .map((c) => c.id);
    const approveIds = chosen
      .filter((c) => c.status === "review" && !c.blocked)
      .map((c) => c.id);
    const sendIds = chosen
      .filter((c) => c.status === "approved" && !c.blocked)
      .map((c) => c.id);
    const cancelIds = chosen
      .filter((c) => c.status === "queued")
      .map((c) => c.id);
    const deletable = chosen.filter((c) => canDeleteCustomer(c.status));
    return { chosen, generateIds, approveIds, sendIds, cancelIds, deletable };
  }, [selected, all, writingIds]);
  return { all, rows, base, reviewCount, deferredQuery, ...actions };
}
