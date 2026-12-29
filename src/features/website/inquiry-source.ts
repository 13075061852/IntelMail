import { websiteLanguageLabel } from "../../../shared/website/contact-source";
import type { WebsiteInquiry } from "../../../shared/website/inquiries";

const quoteButtons = new Map([
  ["hero", "首屏询价"],
  ["mixed-order", "混批示例"],
  ["form", "直接填写"],
]);
const notificationStatuses = new Map([
  ["unconfigured", "未配置发信"],
  ["pending", "待发送"],
  ["sending", "发送中"],
  ["retry", "等待重试"],
  ["accepted", "邮件服务商已接收"],
  ["failed", "发送失败"],
]);

export function inquirySource(row: WebsiteInquiry) {
  // Product and contact forms store an origin marker in the company field.
  // Wholesale forms use the same field for the actual company name.
  const company = row.company ?? "";
  const product =
    !row.country && /^(Category|Product) inquiry:\s*(.*)$/i.exec(company);
  const category =
    row.category_slug || (product && product[1].toLowerCase() === "category");
  const title = row.country
    ? `批发询价 #${row.id}`
    : category
      ? "品类询盘"
      : product
        ? "商品询盘"
        : "";
  const details: [string, string][] = [
    ["页面语言", websiteLanguageLabel(row.locale)],
  ];
  if (row.country) {
    const button = row.source_button || "form";
    details.push(
      ["目的地", [row.country, row.city].filter(Boolean).join(" / ")],
      ["询价方式", quoteButtons.get(button) ?? button],
    );
    if (row.source_page) details.push(["入口页", row.source_page]);
    if (row.wholesale_email_status)
      details.push([
        "官网通知邮件",
        notificationStatuses.get(row.wholesale_email_status) ??
          row.wholesale_email_status,
      ]);
  }
  if (row.category_slug) details.push(["来源品类", row.category_slug]);
  if (product && product[2])
    details.push([category ? "品类名称" : "咨询商品", product[2]]);
  return {
    title,
    company:
      !row.country && (product || company === "Website inquiry") ? "" : company,
    details,
  };
}

export function matchesInquiry(
  row: WebsiteInquiry,
  query: string,
  translation?: string,
) {
  const { title, details } = inquirySource(row);
  return [
    row.name,
    row.email,
    row.phone,
    row.company,
    row.message,
    translation,
    title,
    row.locale,
    ...details.map(([, value]) => value),
  ].some((field) => field?.toLowerCase().includes(query));
}
