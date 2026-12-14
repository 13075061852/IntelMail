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
  provider?: "qq" | "zoho" | "google" | "fastmail";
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
/** Distinguish saved logins even if two providers share an email address. */
export function mailboxCacheKey(
  status: Pick<GmailStatus, "mailboxAccounts" | "provider" | "email">,
) {
  const active = status.mailboxAccounts?.find((account) => account.active);
  const email = status.email?.trim().toLowerCase() ?? "";
  return active
    ? mailboxStorageKey(active.id, email)
    : status.provider
      ? mailboxStorageKey(status.provider, email)
      : email;
}
export function mailboxStorageKey(id: string, email: string) {
  return JSON.stringify([id, email.trim().toLowerCase()]);
}
export function mailboxContext(status: GmailStatus) {
  return status.email
    ? JSON.stringify([
        status.provider,
        mailboxCacheKey(status),
        status.connectionRevision ?? 0,
      ])
    : "";
}
export function requireMailboxContext(status: GmailStatus, expected: string) {
  if (!expected || expected !== mailboxContext(status))
    throw new Error("邮箱已切换或重新连接，请刷新后再操作");
}
export function sameMessage(
  expected: InboxMessage | undefined,
  actual: InboxMessage,
) {
  if (!expected) return true;
  if (expected.id !== actual.id) return false;
  const normalize = (value?: string) => value?.trim().replace(/^<|>$/g, "");
  return (
    !expected.messageId ||
    normalize(expected.messageId) === normalize(actual.messageId)
  );
}
export type GmailAction = {
  type:
    | "cancel"
    | "disconnect"
    | "verify"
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
  context?: string;
  revision: number;
  searchReadStates?: Record<string, boolean>;
  account?: string;
  messages: InboxMessage[];
  syncing: boolean;
  updatingIds: string[];
  lastSyncedAt?: string;
  error?: string;
  newCount: number;
  /** Unread messages within each account's newest inbox window. */
  unreadByAccount?: Record<string, number>;
  pollSeconds: number;
  /** How many of the newest inbox messages the current window requests. */
  limit: number;
  /** True when the last sync filled the whole window, so older mail may exist. */
  hasMore: boolean;
};
export const recentMailboxLimit = 20;
export function countRecentUnread(messages: InboxMessage[]) {
  const ids = new Set<string>();
  let unread = 0;
  for (const message of messages) {
    if (ids.has(message.id)) continue;
    ids.add(message.id);
    if (message.unread) unread++;
    if (ids.size === recentMailboxLimit) break;
  }
  return unread;
}
export const emptyMailbox = (): MailboxSnapshot => ({
  revision: 0,
  messages: [],
  syncing: false,
  updatingIds: [],
  newCount: 0,
  pollSeconds: 30,
  limit: recentMailboxLimit,
  hasMore: false,
});
export type InboxMessage = {
  id: string;
  messageId?: string;
  from: string;
  to?: string;
  replyTo?: string;
  inReplyTo?: string;
  references?: string[];
  threadId?: string;
  subject: string;
  date: string;
  snippet: string;
  unread: boolean;
  body?: string;
  attachmentNames?: string[];
  /** Sanitized HTML for rich mail rendering. */
  htmlBody?: string;
};
export function mailTimestamp(value: string): number {
  if (/^\d{10,13}$/.test(value))
    return Number(value) * (value.length === 10 ? 1000 : 1);
  return Date.parse(value) || 0;
}
