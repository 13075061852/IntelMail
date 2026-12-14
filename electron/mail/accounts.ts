import type { Settings } from "../../shared/domain.js";
import { mailAccount, savedMailAccounts } from "../../shared/mail/accounts.js";
import type { Store } from "../store.js";

/** Keep the active transport secret for existing mail services, but never reuse it for a different identity. */
export function prepareMailAccount(
  store: Pick<Store, "secret" | "setSecrets" | "deleteSecret">,
  before: Settings,
  next: Settings,
  password?: string,
) {
  const old = mailAccount(before);
  const selected = mailAccount(next);
  const entries: [string, string][] = [];
  const legacy = store.secret("smtp");
  if (old.smtpUser && legacy) entries.push([`mail-account:${old.id}`, legacy]);
  const credential =
    password ||
    (selected.id === old.id
      ? legacy
      : store.secret(`mail-account:${selected.id}`));
  if (credential)
    entries.push(
      [`mail-account:${selected.id}`, credential],
      ["smtp", credential],
    );
  if (entries.length) store.setSecrets(entries);
  if (!credential) store.deleteSecret("smtp");
  next.smtpPasswordSet = !!credential;
  const accounts = savedMailAccounts(before).map((a) =>
    a.id === old.id ? { ...a, smtpPasswordSet: !!legacy } : a,
  );
  if (selected.smtpUser) {
    const saved = { ...selected, smtpPasswordSet: !!credential };
    const index = accounts.findIndex((a) => a.id === selected.id);
    if (index < 0) accounts.push(saved);
    else accounts[index] = saved;
  }
  next.mailAccounts = accounts;
}
