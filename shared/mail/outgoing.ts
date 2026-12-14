export type MailDraft = {
  id: string;
  account: string;
  to: string;
  subject: string;
  body: string;
  attachPersonalCard?: boolean;
  personalCardImage?: string;
  version: number;
  approvedVersion?: number;
  status: "draft" | "approved" | "sending" | "sent" | "failed" | "uncertain";
  replyMessageId?: string;
  replyInternetMessageId?: string;
  replyThreadId?: string;
  customerId?: string;
  senderAccountId?: string;
  replySubject?: string;
  followUpSendId?: string;
  archivedAt?: string;
  priorVersions?: {
    customerId?: string;
    to?: string;
    version: number;
    subject: string;
    body: string;
    savedAt: string;
  }[];
  savedAt?: string;
  createdAt: string;
  updatedAt: string;
  sentAt?: string;
  providerMessageId?: string;
  error?: string;
  resolutions?: {
    outcome: "sent" | "not-sent";
    note: string;
    at: string;
    version: number;
  }[];
};
export type MailDraftAction =
  | { type: "archive"; id: string; version: number; archive: boolean }
  | { type: "follow-up"; customerId: string; sendRecordId: string }
  | {
      type: "resolve";
      id: string;
      version: number;
      outcome: "sent" | "not-sent";
      note: string;
    }
  | {
      type: "save";
      attachPersonalCard?: boolean;
      account: string;
      id?: string;
      version?: number;
      to: string;
      subject: string;
      body: string;
    }
  | { type: "reply"; account: string; messageId: string; customerId?: string }
  | { type: "forward"; account: string; messageId: string }
  | { type: "approve" | "send"; id: string; version: number }
  /** Save, approve and send a hand-written mail in a single step. */
  | {
      type: "send-now";
      attachPersonalCard?: boolean;
      account: string;
      id?: string;
      version?: number;
      to: string;
      subject: string;
      body: string;
    };

export const draftStatus: Record<MailDraft["status"], string> = {
  draft: "草稿",
  approved: "已审核",
  sending: "正在发送",
  sent: "已发送",
  failed: "发送失败",
  uncertain: "待核查",
};
