/** Storage keys and push parsing shared by the Google API mailbox service. */

/** One secret row per mailbox, so accounts never overwrite each other. */
export const LEGACY_GOOGLE_TOKEN_SECRET = "google-gmail-api:token";
export const LEGACY_GOOGLE_HISTORY_SECRET = "google-gmail-api:history";
export const GOOGLE_ACCOUNTS_SECRET = "google-gmail-api:accounts";
export const GOOGLE_ACTIVE_SECRET = "google-gmail-api:active";

export function normalizeGoogleEmail(value: string) {
  return value.trim().toLowerCase();
}

export function googleTokenSecret(email: string) {
  return `${LEGACY_GOOGLE_TOKEN_SECRET}:${normalizeGoogleEmail(email)}`;
}

export function googleHistorySecret(email: string) {
  return `${LEGACY_GOOGLE_HISTORY_SECRET}:${normalizeGoogleEmail(email)}`;
}

/** The saved account list; corrupt or hand-edited values degrade to an empty list. */
export function parseGoogleAccounts(value: string | undefined): string[] {
  if (!value) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const emails = parsed
    .filter((item): item is string => typeof item === "string")
    .map(normalizeGoogleEmail)
    .filter((item) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item));
  return [...new Set(emails)];
}

function decode(value: string) {
  const trimmed = value.trim();
  if (trimmed.startsWith("{")) return trimmed;
  // Some transports hand the base64 payload over untouched.
  try {
    return atob(trimmed.replace(/-/g, "+").replace(/_/g, "/"));
  } catch {
    return "";
  }
}

/** Gmail push bodies carry the mailbox they belong to, which routing needs. */
export function parseGooglePush(
  raw: string,
): { email: string; historyId?: string } | undefined {
  const text = decode(raw);
  if (!text) return;
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return;
  }
  if (!payload || typeof payload !== "object") return;
  const record = payload as Record<string, unknown>;
  const email =
    typeof record.emailAddress === "string"
      ? normalizeGoogleEmail(record.emailAddress)
      : "";
  if (!email) return;
  const historyId =
    typeof record.historyId === "string"
      ? record.historyId
      : typeof record.historyId === "number"
        ? String(record.historyId)
        : undefined;
  return { email, ...(historyId ? { historyId } : {}) };
}

/** The active mailbox is already named in the card header, so one row is noise. */
export function showGoogleAccountList(count: number, connected: boolean) {
  return count > (connected ? 1 : 0);
}

function jsonObject(
  text: string | undefined,
): Record<string, unknown> | undefined {
  if (!text) return;
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value))
      return value as Record<string, unknown>;
    return undefined;
  } catch {
    return;
  }
}
const textField = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";

/** Installed-app and web client downloads both carry these two fields. */
export function parseOAuthClient(
  text: string | undefined,
): { client_id: string; client_secret: string } | undefined {
  const cfg = jsonObject(text);
  if (!cfg) return;
  const block = cfg.installed ?? cfg.web ?? cfg;
  if (
    !block ||
    typeof block !== "object" ||
    !("client_id" in block) ||
    !("client_secret" in block)
  )
    return;
  const client_id = textField(block.client_id);
  const client_secret = textField(block.client_secret);
  if (!client_id || !client_secret) return;
  return { client_id, client_secret };
}

/** Push needs a service account; absent or malformed keys simply mean polling. */
export function parsePubsubKey(text: string | undefined):
  | {
      projectId: string;
      credentials: { client_email: string; private_key: string };
    }
  | undefined {
  const cfg = jsonObject(text);
  if (!cfg) return;
  const client_email = textField(cfg.client_email);
  const private_key =
    typeof cfg.private_key === "string" && cfg.private_key.trim()
      ? cfg.private_key
      : "";
  if (!client_email || !private_key) return;
  return {
    projectId: textField(cfg.project_id) || "my-project-intelmail",
    credentials: { client_email, private_key },
  };
}

/**
 * Parses either a unified IntelMail bundle (`{ oauth, pubsub }`) or a
 * standalone Google Cloud OAuth / Pub/Sub JSON file.
 */
export function parseGoogleBundle(text: string | undefined):
  | {
      oauth?: { client_id: string; client_secret: string };
      pubsubRaw?: string;
    }
  | undefined {
  const record = jsonObject(text);
  if (!record) return;
  const oauth =
    record.oauth !== undefined
      ? parseOAuthClient(
          typeof record.oauth === "string"
            ? record.oauth
            : JSON.stringify(record.oauth),
        )
      : parseOAuthClient(text);
  const pubsubCandidate =
    record.pubsub !== undefined
      ? typeof record.pubsub === "string"
        ? record.pubsub
        : JSON.stringify(record.pubsub)
      : text;
  const pubsubRaw = parsePubsubKey(pubsubCandidate)
    ? pubsubCandidate
    : undefined;
  if (!oauth && !pubsubRaw) return;
  return {
    ...(oauth ? { oauth } : {}),
    ...(pubsubRaw ? { pubsubRaw } : {}),
  };
}
