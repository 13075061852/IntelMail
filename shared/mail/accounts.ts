import type { MailAccount, Settings } from "../domain.js";

export const MAIL_ACCOUNT_COLORS = [
  "#4f63e8",
  "#168b83",
  "#d18a23",
  "#c6536f",
  "#8157c7",
  "#3b82b6",
] as const;

export function defaultMailAccountColor(id: string) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return MAIL_ACCOUNT_COLORS[hash % MAIL_ACCOUNT_COLORS.length];
}

export function mailAccountColor(account: Pick<MailAccount, "id" | "color">) {
  return account.color || defaultMailAccountColor(account.id);
}

export function mailAccount(settings: Settings): MailAccount {
  const kind =
    settings.smtpHost.toLowerCase() === "smtp.qq.com" ? "qq" : "smtp";
  const identity = [
    kind,
    settings.smtpHost.toLowerCase(),
    settings.smtpPort,
    settings.smtpUser.trim().toLowerCase(),
    settings.smtpSecure,
  ];
  return {
    id: encodeURIComponent(JSON.stringify(identity)),
    kind,
    smtpHost: settings.smtpHost,
    smtpPort: settings.smtpPort,
    smtpUser: settings.smtpUser.trim(),
    smtpSecure: settings.smtpSecure,
    smtpPasswordSet: settings.smtpPasswordSet,
    color: settings.mailAccounts?.find(
      (account) => account.id === encodeURIComponent(JSON.stringify(identity)),
    )?.color,
  };
}

export function savedMailAccounts(settings: Settings): MailAccount[] {
  const accounts = [...(settings.mailAccounts ?? [])];
  const current = mailAccount(settings);
  if (current.smtpUser && !accounts.some((a) => a.id === current.id))
    accounts.push(current);
  return accounts;
}
