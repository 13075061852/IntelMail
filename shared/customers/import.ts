import type { AppState, Command, Customer, CustomerInput } from "../domain.js";
import { changeProfile, customerInput } from "./profile.js";
import { editWorkspace, plain } from "../state-edit.js";
import { log } from "../audit.js";
import { submitting } from "./review.js";

type ImportCommand = Extract<Command, { type: "import" }>;
type Row = Record<string, string>;
const signature = (row: Row) =>
  JSON.stringify(
    Object.keys(row)
      .sort()
      .map((key) => [key, row[key]]),
  );
const rowKey = (c: CustomerInput) =>
  c.sourceRows?.length ? JSON.stringify(c.sourceRows.map(signature)) : "";

/** Blank addresses are independent leads. Only exact source rows count as duplicates. */
function indexOfRows(existing: readonly CustomerInput[]) {
  const seen = new Set<string>();
  for (const c of existing)
    if (!c.email) {
      const key = rowKey(c);
      if (key) seen.add(key);
    }
  return (c: CustomerInput) => {
    const key = rowKey(c);
    if (!key) return false;
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  };
}

export function importCounts(
  customers: readonly CustomerInput[],
  existing: readonly CustomerInput[],
) {
  const emails = new Set(
    existing.map((c) => c.email.toLowerCase()).filter(Boolean),
  );
  const duplicateRow = indexOfRows(existing);
  let duplicates = 0;
  for (const customer of customers) {
    const email = customer.email.toLowerCase();
    if (email ? emails.has(email) : duplicateRow(customer)) duplicates++;
    else if (email) emails.add(email);
  }
  return { duplicates, added: customers.length - duplicates };
}

type Entry = { row: Customer; index?: number; known?: Set<string> };
const fields = ["name", "website", "country", "contact", "industry"] as const;
function sameRow(a: Row, b: Row) {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key])
  );
}
// Only ask Immer for an editable record when at least one value actually changes.
function writable(state: AppState, entry: Entry) {
  if (entry.index !== undefined) {
    entry.row = state.customers[entry.index];
    entry.index = undefined;
  }
  return entry.row;
}

function mergeProfile(
  state: AppState,
  entry: Entry,
  input: CustomerInput,
  overwrite: ImportCommand["overwrite"],
) {
  const previous = entry.row;
  if (submitting(previous.status)) return;
  let next: CustomerInput | undefined;
  for (const key of fields) {
    if (
      !input[key] ||
      previous[key] === input[key] ||
      (previous[key] && !overwrite?.includes(key))
    )
      continue;
    next ??= { ...previous };
    next[key] = input[key];
  }
  if (next) changeProfile(writable(state, entry), next);
}

function mergeSources(state: AppState, entry: Entry, sources: Row[]) {
  const original = entry.row.sourceRows;
  if (
    original?.length === 1 &&
    sources.length === 1 &&
    sameRow(original[0], sources[0])
  )
    return;
  const known = (entry.known ??= new Set((original ?? []).map(signature)));
  for (const source of sources) {
    const key = signature(source);
    if (known.has(key)) continue;
    (writable(state, entry).sourceRows ??= []).push(source);
    known.add(key);
  }
}

function collectRows(
  state: AppState,
  command: ImportCommand,
  added: Customer[],
) {
  const rows = plain(state.customers);
  const seen = new Map<string, Entry>();
  for (const [index, row] of rows.entries()) {
    if (row.email) seen.set(row.email.toLowerCase(), { row, index });
  }
  const duplicateRow = indexOfRows(rows);
  const denied = new Set(
    plain(state.contactRules)?.map((r) => r.email.toLowerCase()),
  );
  for (const row of command.customers) {
    const input = customerInput.parse(row);
    const email = input.email.toLowerCase();
    const existing = email ? seen.get(email) : undefined;
    if (existing) {
      mergeProfile(state, existing, input, command.overwrite);
      if (input.sourceRows?.length)
        mergeSources(state, existing, input.sourceRows);
      continue;
    }
    if (!email && duplicateRow(input)) continue;
    const customer: Customer = {
      ...input,
      id: crypto.randomUUID(),
      status: "new",
      sources: [],
      drafts: [],
      blocked: denied.has(email),
    };
    added.push(customer);
    if (email) seen.set(email, { row: customer });
  }
}

/** Both imports and file monitoring publish one snapshot. Existing changes
 * use copy-on-write. Newly parsed rows belong to this batch, so append them
 * after the transaction instead of walking all their cells a second time. */
export function mergeCustomers(
  original: AppState,
  command: ImportCommand,
): AppState {
  const added: Customer[] = [];
  const base = original.demo
    ? {
        ...plain(original),
        customers: plain(original.customers).filter(
          (c) => !c.id.startsWith("demo-"),
        ),
      }
    : original;
  const state = editWorkspace(base, (s) => {
    if (s.demo) {
      s.demo = false;
      log(s, "退出示例工作区", "导入真实名单后自动退出示例空间");
    }
    collectRows(s, command, added);
    log(s, "导入", `${added.length} 位新客户，重复邮箱的已有资料已补充保留`);
  });
  return added.length
    ? { ...state, customers: [...added, ...state.customers] }
    : state;
}
