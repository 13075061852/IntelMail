import { z } from "zod";
import {
  customerInput,
  type CustomerInput,
  type ImportAnalysis,
} from "../domain.js";
import { addressHeaders, countryFromAddress } from "./import-country.js";

const mappingSchema = z.object({
  name: z.string().nullable(),
  email: z.string().nullable(),
  website: z.string().nullable(),
  country: z.string().nullable(),
  contact: z.string().nullable(),
  industry: z.string().nullable(),
});
export const importFields = [
  "name",
  "email",
  "website",
  "country",
  "contact",
  "industry",
] as const;
const aliases: Record<(typeof importFields)[number], string[]> = {
  name: [
    "公司",
    "公司名称",
    "客户名称",
    "企业名称",
    "客户",
    "company",
    "companyname",
    "name",
    "customer",
    "customername",
  ],
  email: [
    "邮箱",
    "电子邮箱",
    "邮箱地址",
    "电子邮件",
    "邮件",
    "联系邮箱",
    "email",
    "emailaddress",
    "e-mail",
    "mail",
  ],
  website: [
    "网站",
    "官网",
    "公司网站",
    "网址",
    "website",
    "url",
    "web",
    "companywebsite",
  ],
  country: [
    "国家",
    "国家地区",
    "国家/地区",
    "country",
    "country/region",
    "countryregion",
    "region",
  ],
  contact: ["联系人", "姓名", "联系人姓名", "contact", "contactname", "person"],
  industry: [
    "行业",
    "产业",
    "细分行业",
    "主营业务",
    "业务类型",
    "类别",
    "分类",
    "industry",
    "sector",
    "category",
    "businesstype",
  ],
};
const normalized = (header: string) =>
  header
    .trim()
    .toLowerCase()
    .replace(/[\s_（）()]+/g, "");
export function inferImportMapping(
  rows: Record<string, string>[],
): ImportAnalysis {
  const headers = Object.keys(rows[0] ?? {});
  const mapping: ImportAnalysis["mapping"] = {
    name: null,
    email: null,
    website: null,
    country: null,
    contact: null,
    industry: null,
  };
  for (const field of importFields) {
    const matches = headers.filter((h) =>
      aliases[field].includes(normalized(h)),
    );
    if (matches.length === 1) mapping[field] = matches[0];
  }
  return { mapping, notes: [] };
}

export function parseImportAnalysis(
  text: string,
  headers: string[],
): ImportAnalysis {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  if (!cleaned)
    throw new Error(
      "AI 未返回分析结果，可能是模型连接或服务异常。可手动选择字段后导入。",
    );
  let result: unknown;
  try {
    result = JSON.parse(cleaned);
  } catch {
    throw new Error(
      "AI 返回的结果不是完整 JSON，无法读取字段映射。可手动选择字段后导入。",
    );
  }
  const parsed = z
    .object({
      mapping: mappingSchema,
      notes: z.array(z.string().max(300)).max(10).catch([]),
    })
    .safeParse(result);
  if (!parsed.success)
    throw new Error("AI 返回的字段映射格式不正确。可手动选择字段后导入。");
  for (const header of Object.values(parsed.data.mapping))
    if (header !== null && !headers.includes(header))
      throw new Error("AI 返回了不存在的列名，请手动选择字段。");
  return {
    mapping: parsed.data.mapping,
    notes: parsed.data.notes,
  };
}

export function uniqueImportHeaders(headers: string[]): string[] {
  const used = new Set<string>();
  return headers.map((header, index) => {
    const base = header || `未命名列 ${index + 1}`;
    let key = base;
    let suffix = 2;
    while (used.has(key)) key = `${base} (${suffix++})`;
    used.add(key);
    return key;
  });
}

export function importCustomersFromRows(
  rows: Record<string, string>[],
  mapping: ImportAnalysis["mapping"],
): CustomerInput[] {
  return rows.flatMap((row) => {
    if (!Object.values(row).some((value) => String(value).trim())) return [];
    const value = (field: (typeof importFields)[number]) =>
      mapping[field] ? String(row[mapping[field]!] ?? "").trim() : "";
    let website = value("website");
    if (website && !/^[a-z][a-z\d+.-]*:/i.test(website))
      website = `https://${website}`;
    const websiteResult = customerInput.shape.website.safeParse(website);
    const emailResult = customerInput.shape.email.safeParse(value("email"));
    const first =
      Object.entries(row).find(
        ([header]) => normalized(header) === "firstname",
      )?.[1] ?? "";
    const last =
      Object.entries(row).find(
        ([header]) => normalized(header) === "lastname",
      )?.[1] ?? "";
    // Files without a country column still carry it inside the postal address.
    const country =
      value("country") ||
      countryFromAddress(
        Object.entries(row)
          .filter(([header]) => addressHeaders.test(header))
          .map(([, cell]) => String(cell ?? ""))
          .join(", "),
      ) ||
      "";
    return [
      {
        name: value("name").slice(0, 200),
        email: emailResult.success ? emailResult.data : "",
        website: websiteResult.success ? websiteResult.data : "",
        country: country.slice(0, 100),
        contact: (
          value("contact") || [first, last].filter(Boolean).join(" ")
        ).slice(0, 100),
        industry: value("industry").slice(0, 200),
        // Always retain every original column and value, including invalid addresses and long text.
        sourceRows: [{ ...row }],
      },
    ];
  });
}
