import type { Customer } from "../domain.js";

const keyOf = (key: string) =>
  key
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
const labels: Record<string, string> = {
  company: "公司",
  companyname: "公司",
  公司名称: "公司",
  企业名称: "公司",
  公司: "公司",
  email: "邮箱",
  emailaddress: "邮箱",
  mail: "邮箱",
  邮箱: "邮箱",
  电子邮件: "邮箱",
  电子邮箱: "邮箱",
  website: "官网",
  url: "官网",
  官网: "官网",
  网站: "官网",
  网址: "官网",
  contact: "联系人",
  contactname: "联系人",
  联系人: "联系人",
  联系人姓名: "联系人",
  firstname: "名",
  lastname: "姓",
  title: "职位",
  jobtitle: "职位",
  职位: "职位",
  country: "国家 / 地区",
  国家: "国家 / 地区",
  region: "国家 / 地区",
  国家地区: "国家 / 地区",
  industry: "行业",
  sector: "行业",
  行业: "行业",
  address: "地址",
  地址: "地址",
  companyaddress: "公司地址",
  公司地址: "公司地址",
  companyphone: "公司电话",
  公司电话: "公司电话",
  phone: "电话",
  telephone: "电话",
  电话: "电话",
  mobile: "手机",
  手机: "手机",
  notes: "备注",
  note: "备注",
  备注: "备注",
};
function comparable(label: string, value: string) {
  let text = value.trim().toLowerCase().replace(/\s+/g, " ");
  if (label === "官网")
    text = text.replace(/^https?:\/\//, "").replace(/\/$/, "");
  return text;
}
/** Display-only merge. Original source rows and customer data are never changed. */
export function customerProfileFields(customer: Customer): [string, string][] {
  const fields = new Map<
    string,
    { label: string; values: string[]; seen: Set<string> }
  >();
  const add = (label: string, value: string) => {
    if (!value.trim()) return;
    const key = keyOf(label);
    const group = fields.get(key) ?? {
      label,
      values: [],
      seen: new Set<string>(),
    };
    const comparison = comparable(label, value);
    if (!group.seen.has(comparison)) {
      group.values.push(value);
      group.seen.add(comparison);
    }
    fields.set(key, group);
  };
  const normalized: [string, string][] = [
    ["联系人", customer.contact],
    ["邮箱", customer.email],
    ["官网", customer.website],
    ["公司", customer.name],
    ["国家 / 地区", customer.country],
    ["行业", customer.industry],
  ];
  // Start from the original data so unmapped columns and differing values remain visible.
  for (const row of customer.sourceRows ?? []) {
    const first =
      Object.entries(row).find(([key]) => keyOf(key) === "firstname")?.[1] ??
      "";
    const last =
      Object.entries(row).find(([key]) => keyOf(key) === "lastname")?.[1] ?? "";
    const combined = [first.trim(), last.trim()].filter(Boolean).join(" ");
    const mergedName =
      !!combined &&
      comparable("联系人", combined) === comparable("联系人", customer.contact);
    if (mergedName) add("联系人", customer.contact);
    for (const [key, value] of Object.entries(row)) {
      const normalizedKey = keyOf(key);
      if (mergedName && ["firstname", "lastname"].includes(normalizedKey))
        continue;
      add(labels[normalizedKey] ?? key.trim(), value);
    }
  }
  for (const [label, value] of normalized) {
    // A manual mapping may originate from a column with an unknown header.
    if (
      value.trim() &&
      [...fields.values()].some((group) =>
        group.values.some(
          (v) =>
            comparable(label, v) === comparable(label, value) ||
            (group.label === label &&
              v.length > value.length &&
              v.startsWith(value)),
        ),
      )
    )
      continue;
    add(label, value);
  }
  return [...fields.values()].map((group) => [
    group.label,
    group.values.join("\n"),
  ]);
}
