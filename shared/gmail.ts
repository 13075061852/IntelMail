export type GoogleAccountStatus = {
  email: string;
  active: boolean;
  watchExpiresAt?: string;
};
export type MailboxAccountStatus = {
  /** Stable, provider-scoped ID used for mailbox switching. */
  id: string;
  email: string;
  provider: "qq" | "zoho" | "fastmail" | "google";
  active: boolean;
};
export type GmailStatus = {
  provider?: "codex" | "qq" | "zoho" | "google" | "fastmail";
  codexAvailable?: boolean;
  readStateSupported?: boolean;
  connectionRevision?: number;
  configured: boolean;
  connected: boolean;
  email?: string;
  flow: "idle" | "authorizing" | "error";
  error?: string;
  /** Every authorized Google mailbox, in sign-in order. */
  googleAccounts?: GoogleAccountStatus[];
  /** All locally saved accounts that can supply an inbox. */
  mailboxAccounts?: MailboxAccountStatus[];
  /** OAuth client JSON is available for authorizing new mailboxes. */
  oauthConfigured?: boolean;
  /** Pub/Sub push is available; otherwise the inbox polls. */
  pushConfigured?: boolean;
};
export type GmailAction = {
  type:
    | "cancel"
    | "disconnect"
    | "verify"
    | "connect-codex"
    | "connect-qq"
    | "connect-zoho"
    | "connect-google"
    /** Authorize one more mailbox; Google asks which account to use. */
    | "connect-google-account"
    /** Change which connected mailbox the inbox and sending identity use. */
    | "switch-google-account"
    /** Switch among any locally saved mailbox provider. */
    | "switch-mailbox"
    /** Sign out a single mailbox. */
    | "disconnect-google-account";
  email?: string;
  accountId?: string;
};
export type MailboxSnapshot = {
  revision: number;
  searchReadStates?: Record<string, boolean>;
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
  inReplyTo?: string;
  references?: string[];
  threadId?: string;
  subject: string;
  date: string;
  snippet: string;
  unread: boolean;
  body?: string;
  /** Sanitized, image-free HTML for rich mail rendering. */
  htmlBody?: string;
};
