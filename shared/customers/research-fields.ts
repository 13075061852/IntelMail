import type { Customer } from "../domain.js";

export const extraColumnLimit = 12;
export const extraRowLimit = 5;
export const extraCellLimit = 500;
export const extraDataLimit = 8000;
export const canShareColumn = (key: string) =>
  !!key.trim() &&
  key.length <= 120 &&
  !["__proto__", "prototype", "constructor"].includes(key);

/** Raw rows remain local. Only this generation's explicit column selection is projected. */
export function researchRows(
  customer: Pick<Customer, "sourceRows" | "sourceIdentityChanged">,
  columns: readonly string[] = [],
) {
  if (
    customer.sourceIdentityChanged ||
    !customer.sourceRows?.length ||
    !columns.length
  )
    return [];
  const selected = [...new Set(columns.filter(canShareColumn))].slice(
    0,
    extraColumnLimit,
  );
  let remaining = extraDataLimit;
  const rows: Record<string, string>[] = [];
  for (const row of customer.sourceRows) {
    if (remaining <= 0 || rows.length >= extraRowLimit) break;
    const entries: [string, string][] = [];
    for (const key of selected) {
      if (
        !Object.hasOwn(row, key) ||
        !row[key]?.trim() ||
        remaining <= key.length
      )
        continue;
      const value = row[key]
        .trim()
        .slice(0, Math.min(extraCellLimit, remaining - key.length));
      remaining -= key.length + value.length;
      entries.push([key, value]);
    }
    if (entries.length) rows.push(Object.fromEntries(entries));
  }
  return rows;
}

export function generationIdentity(c: Customer) {
  const draft = c.drafts.at(-1);
  return JSON.stringify([
    c.name,
    c.email,
    c.website,
    c.contact,
    c.industry,
    c.country,
    c.sourceIdentityChanged,
    draft?.version,
    draft?.identityChanged,
    draft?.feedback,
  ]);
}
