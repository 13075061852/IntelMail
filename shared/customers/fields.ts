import { customerProfileFields } from "./profile-view.js";
import type { Customer } from "../domain.js";

/**
 * List columns are chosen from data that is actually present in the list, in the
 * order of usefulness for sales. Contact, company, and email are already shown
 * in the customer cell, so they are not candidates.
 */
export const customerListCandidates = [
  "职位",
  "行业",
  "公司电话",
  "地址",
  "国家 / 地区",
  "官网",
] as const;

/** A column is only worth showing when most rows have a value that differs. */
const coverage = 0.6;

export interface CustomerListColumn {
  label: string;
  values: Map<string, string>;
}

export function pickCustomerListColumns(
  customers: Customer[],
  limit = 2,
  fields: (
    customer: Customer,
  ) => readonly [string, string][] = customerProfileFields,
): CustomerListColumn[] {
  if (!customers.length) return [];
  const minimum = Math.max(2, Math.ceil(customers.length * coverage));
  const valuesByLabel = new Map<string, Map<string, string>>(
    customerListCandidates.map((label) => [label, new Map()]),
  );
  for (const customer of customers) {
    for (const [label, value] of fields(customer)) {
      const trimmed = value.trim();
      if (trimmed) valuesByLabel.get(label)?.set(customer.id, trimmed);
    }
  }
  const picked: CustomerListColumn[] = [];
  for (const [label, values] of valuesByLabel) {
    if (picked.length >= limit) break;
    if (values.size < minimum) continue;
    const first = values.values().next().value?.toLowerCase();
    let varied = false;
    for (const value of values.values())
      if (value.toLowerCase() !== first) {
        varied = true;
        break;
      }
    if (!varied) continue;
    picked.push({ label, values });
  }
  return picked;
}

/** Renderer snapshots keep their row identity until an edit or import replaces it. */
export function createCustomerColumnPicker() {
  const cache = new WeakMap<Customer, [string, string][]>();
  const allowed = new Set<string>(customerListCandidates);
  const read = (customer: Customer) => {
    let row = cache.get(customer);
    if (!row) {
      row = customerProfileFields(customer).filter(([label]) =>
        allowed.has(label),
      );
      cache.set(customer, row);
    }
    return row;
  };
  return (customers: Customer[], limit = 2) =>
    pickCustomerListColumns(customers, limit, read);
}
