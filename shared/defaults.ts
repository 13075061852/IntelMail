import type { AppState, Company, Status } from "./models.js";

export const defaultCompany: Company = {
  name: "DawnriseCamp",
  website: "https://www.dawnrisecamp.com",
  contactName: "Dawson",
  phone: "+86 155 8898 3078",
  address: "Qingdao, Shandong, China",
  products:
    "Durable outdoor backpacks, trekking poles, compact camping chairs, insulated cooler boxes, and collapsible utility wagons. OEM/ODM, private labeling, custom materials, colors, packaging, sample testing, and secondary quality inspections.",
  advantages:
    "China-based outdoor products sourcing and OEM/ODM supplier. Write concise, factual outreach messages that connect the customer’s verified needs with suitable outdoor products, without inventing claims.",
  signature:
    "Best regards,\n\nDawson\nFounder, DawnriseCamp\nwww.dawnrisecamp.com",
  language: "English",
  personalName: "TOM ZHANG",
  personalTitle: "Sales Manager, Outdoor Gear",
  personalEmail: "tom@dawnriseteam.com",
  personalWebsite: "dawnrisecamp.com",
};
export const emptyState = (): AppState => ({
  customers: [],
  company: { ...defaultCompany },
  settings: {
    mailTransport: "smtp",
    inboxProvider: "google-api",
    provider: "openai",
    model: "gpt-4.1-mini",
    baseUrl: "",
    apiKeySet: false,
    smtpHost: "",
    smtpPort: 465,
    smtpUser: "",
    smtpSecure: true,
    smtpPasswordSet: false,
    generationConcurrency: 3,
    intervalSeconds: 60,
    dailyLimit: 100,
    sendScheduleEnabled: false,
    sendScheduleTime: "20:00",
    sendBatchMin: 10,
    sendBatchMax: 20,
    customerImportPath: "",
  },
  audit: [],
  queuePaused: true,
  demo: false,
});

export function demoState(): AppState {
  const s = emptyState();
  s.demo = true;
  // Demo data follows the bundled DawnriseCamp postcard so the company form,
  // preview and attached card describe the same business by default.
  s.company = { ...defaultCompany };
  const rows = [
    ["Northline Studio", "Emma Wilson", "英国", "建筑设计", "review"],
    ["Forma Living", "Lucas Martin", "法国", "家居零售", "review"],
    ["Atelier & Co.", "Sophie Laurent", "法国", "室内设计", "review"],
    ["Arc Spaces", "James Parker", "澳大利亚", "商业空间", "approved"],
    ["Nordic Habitat", "Oliver Jensen", "丹麦", "家具设计", "new"],
    ["Vela Hospitality", "Isabella Rossi", "意大利", "酒店管理", "new"],
    ["Fieldwork Design", "Noah Williams", "美国", "建筑设计", "new"],
  ];
  s.customers = rows.map(([name, contact, country, industry, status], i) => ({
    id: `demo-${i}`,
    name,
    contact,
    country,
    industry,
    email: `hello${i}@example.com`,
    website: "https://example.com",
    status: status as Status,
    blocked: false,
    research:
      status === "new"
        ? undefined
        : "示例研究：客户关注商业空间的设计品质与照明灵活性。这里仅展示审批流程，未进行真实网络研究。",
    sources: [],
    drafts:
      status === "new"
        ? []
        : [
            {
              version: 1,
              approvedVersion: status === "approved" ? 1 : undefined,
              subject: `Outdoor gear sourcing for ${name}`,
              body: `Hi ${contact.split(" ")[0]},\n\nI’m Dawson from DawnriseCamp. We supply outdoor gear and camping equipment for brands and retailers, with OEM/ODM support for private-label projects.\n\nI’d love to learn how your team approaches upcoming outdoor product ranges. We can support custom materials, colors, packaging, sampling, and quality inspections.\n\nWould you be open to a short introduction? I’d be happy to share our product catalogue.\n\nBest regards,\n\nDawson\nFounder, DawnriseCamp\nwww.dawnrisecamp.com`,
              createdAt: new Date().toISOString(),
              feedback:
                name === "Vela Hospitality"
                  ? "开头再简短一些，避免泛泛而谈。"
                  : undefined,
            },
          ],
  }));
  return s;
}
