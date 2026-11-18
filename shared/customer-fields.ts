import { customerProfileFields } from "./customer-profile.js";
import type { Customer } from "./domain.js";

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
): CustomerListColumn[] {
  if (!customers.length) return [];
  const minimum = Math.max(2, Math.ceil(customers.length * coverage));
  const valuesByLabel = new Map<string, Map<string, string>>(
    customerListCandidates.map((label) => [label, new Map()]),
  );
  for (const customer of customers) {
    for (const [label, value] of customerProfileFields(customer)) {
      const trimmed = value.trim();
      if (trimmed) valuesByLabel.get(label)?.set(customer.id, trimmed);
    }
  }
  const picked: CustomerListColumn[] = [];
  for (const [label, values] of valuesByLabel) {
    if (picked.length >= limit) break;
    if (values.size < minimum) continue;
    if (new Set([...values.values()].map((value) => value.toLowerCase())).size < 2) continue;
    picked.push({ label, values });
  }
  return picked;
}
