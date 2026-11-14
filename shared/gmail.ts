export type GmailStatus = {
  provider?: "codex" | "qq" | "google";
  codexAvailable?: boolean;
  readStateSupported?: boolean;
  connectionRevision?: number;
  configured: boolean;
  connected: boolean;
  email?: string;
  flow: "idle" | "authorizing" | "error";
  error?: string;
};
export type GmailAction = {
  type:
    | "cancel"
    | "disconnect"
    | "verify"
    | "connect-codex"
    | "connect-qq"
    | "connect-google"
    /** Same OAuth client, but sign in again so another mailbox can be chosen. */
    | "connect-google-account";
};
export type MailboxSnapshot = {
  revision: number;
  account?: string;
  messages: InboxMessage[];
  syncing: boolean;
  updatingIds: string[];
  lastSyncedAt?: string;
  error?: string;
  newCount: number;
  pollSeconds: number;
  /** How many of the newest inbox messages the current window requests. */
  limit: number;
  /** True when the last sync filled the whole window, so older mail may exist. */
  hasMore: boolean;
};
export const emptyMailbox = (): MailboxSnapshot => ({
  revision: 0,
  messages: [],
  syncing: false,
  updatingIds: [],
  newCount: 0,
  pollSeconds: 30,
  limit: 20,
  hasMore: false,
});
export type InboxMessage = {
  id: string;
  from: string;
  replyTo?: string;
  subject: string;
  date: string;
  snippet: string;
  unread: boolean;
  body?: string;
  /** Sanitized, image-free HTML for rich mail rendering. */
  htmlBody?: string;
};
