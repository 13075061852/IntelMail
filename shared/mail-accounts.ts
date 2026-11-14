import type { MailAccount, Settings } from "./domain.js";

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
  };
}

export function savedMailAccounts(settings: Settings): MailAccount[] {
  const accounts = [...(settings.mailAccounts ?? [])];
  const current = mailAccount(settings);
  if (current.smtpUser && !accounts.some((a) => a.id === current.id))
    accounts.push(current);
  return accounts;
}
