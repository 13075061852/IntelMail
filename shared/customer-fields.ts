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
  const picked: CustomerListColumn[] = [];
  for (const label of customerListCandidates) {
    if (picked.length >= limit) break;
    const values = new Map<string, string>();
    for (const customer of customers) {
      const value =
        customerProfileFields(customer).find(
          ([field]) => field === label,
        )?.[1] ?? "";
      if (value.trim()) values.set(customer.id, value.trim());
    }
    if (values.size < minimum) continue;
    // A column where every customer shows the same text wastes width.
    if (new Set([...values.values()].map((v) => v.toLowerCase())).size < 2)
      continue;
    picked.push({ label, values });
  }
  return picked;
}
