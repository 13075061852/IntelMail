import type { AppState } from "./domain.js";
import { backupSchema } from "./backup/schema.js";
import {
  cardDictionary,
  mapCardImages,
  resolveImage,
} from "./mail/card-images.js";
import { entityId, entityKeys } from "./state-delta.js";
import { recoverInterruptedMail } from "./mail/interruptions.js";

export function exportBusiness(state: AppState) {
  const {
    customers,
    company,
    companyProfiles,
    audit,
    mailDrafts,
    sendRecords,
    customerReplies,
    contactRules,
  } = state;
  const { images, reference } = cardDictionary();
  const data = mapCardImages(
    {
      emailTemplates: state.emailTemplates ?? [],
      company,
      companyProfiles,
      customers: customers.filter((c) => !c.id.startsWith("demo-")),
      audit,
      mailDrafts,
      sendRecords,
      customerReplies,
      contactRules,
    },
    reference,
    true,
  );
  return {
    format: "IntelMail-business" as const,
    version: images.length ? 2 : 1,
    createdAt: new Date().toISOString(),
    ...(images.length ? { images } : {}),
    data,
  };
}

export function parseBusiness(value: unknown) {
  const result = backupSchema.safeParse(value);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new Error(
      "备份格式或内容无效，请检查 " + (first?.path.join(".") || "文件版本"),
    );
  }
  const parsed = result.data;
  const data = mapCardImages(
    parsed.data,
    (image) => {
      if (!image.startsWith("image:")) return image;
      return resolveImage(
        parsed.version === 2 ? (parsed.images ?? []) : [],
        image,
      );
    },
    true,
  );
  for (const kind of entityKeys) {
    const ids = new Set<string>();
    for (const row of data[kind] ?? []) {
      const id = entityId(kind, row);
      if (!id || ids.has(id))
        throw new Error("备份包含重复或无效的记录编号 · " + kind);
      ids.add(id);
    }
  }
  if (data.customers.some((c) => c.id.startsWith("demo-")))
    throw new Error("不能将示例客户恢复到真实工作区");
  return {
    format: parsed.format,
    version: 1 as const,
    createdAt: parsed.createdAt,
    data,
  };
}
export type ValidBackup = ReturnType<typeof parseBusiness>;

export function restoreBusiness(current: AppState, input: unknown): AppState {
  return restoreValidated(current, parseBusiness(input));
}

/** Takes ownership of a validated preview. Credentials and host settings stay local. */
export function restoreValidated(current: AppState, backup: ValidBackup) {
  const next: AppState = {
    ...current,
    mailDrafts: [],
    sendRecords: [],
    customerReplies: [],
    contactRules: [],
    approvalLessons: [],
    ...backup.data,
    // Keep the local source but do not merge it into the restored snapshot on startup.
    settings: current.settings.customerImportPath
      ? { ...current.settings, customerImportPaused: true }
      : current.settings,
    queuePaused: true,
    manualQueuePaused: true,
    automaticMailPaused: true,
    demo: false,
  };
  // Rolling back an old snapshot must not silently opt a customer back in.
  const rules = new Map(
    (next.contactRules ?? []).map((rule) => [rule.email.toLowerCase(), rule]),
  );
  for (const rule of current.contactRules ?? []) {
    const old = rules.get(rule.email.toLowerCase());
    if (!old || old.at < rule.at) rules.set(rule.email.toLowerCase(), rule);
  }
  next.contactRules = Array.from(rules, ([email, rule]) => ({
    ...rule,
    email,
  }));
  recoverInterruptedMail(next);
  for (const c of next.customers) {
    if (["queued", "approved", "rejected"].includes(c.status))
      c.status = "review";
    if (rules.has(c.email.toLowerCase())) c.blocked = true;
    delete c.sendRetry;
    for (const draft of c.drafts) {
      delete draft.approvedVersion;
      delete draft.approvedRecipient;
      delete draft.approvedCompany;
      delete draft.approvedSenderId;
    }
  }
  for (const draft of next.mailDrafts ?? []) {
    if (draft.status === "approved") draft.status = "draft";
    delete draft.approvedVersion;
  }
  return next;
}
export type BackupPreview = {
  token: string;
  customers: number;
  messages: number;
  createdAt: string;
};
