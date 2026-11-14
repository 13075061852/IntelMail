export type MailDraft = {
  id: string;
  account: string;
  to: string;
  subject: string;
  body: string;
  version: number;
  approvedVersion?: number;
  status: "draft" | "approved" | "sending" | "sent" | "failed" | "uncertain";
  replyMessageId?: string;
  replySubject?: string;
  createdAt: string;
  updatedAt: string;
  sentAt?: string;
  providerMessageId?: string;
  error?: string;
};
export type MailDraftAction =
  | {
      type: "save";
      account: string;
      id?: string;
      version?: number;
      to: string;
      subject: string;
      body: string;
    }
  | { type: "reply"; account: string; messageId: string }
  | { type: "approve" | "send"; id: string; version: number }
  /** Save, approve and send a hand-written mail in a single step. */
  | {
      type: "send-now";
      account: string;
      id?: string;
      version?: number;
      to: string;
      subject: string;
      body: string;
    };
