import { GoogleGmailService } from "../../dist-electron/electron/mailbox/google-gmail.js";
import { SavedMailboxMonitor } from "../../dist-electron/electron/mailbox/saved-mailboxes.js";
import { SenderIcons } from "../../dist-electron/electron/mailbox/sender-icons.js";

const accounts = ["inbox-a@example.com", "inbox-b@example.com"];
let current = accounts[0],
  revision = 1;
const mail = new Map(
  accounts.map((email, index) => [
    email,
    ["a", "b", "c"].map((id, n) => ({
      id,
      from: "Reader <buyer" + n + "@example.com>",
      to: email,
      subject: "Test " + (index + 1) + " " + id,
      messageId: id + "-" + index + "@example.com",
      date: new Date(Date.now() - (n + 1) * 60_000).toISOString(),
      snippet: "Inbox fixture",
      unread: true,
    })),
  ]),
);
const calls = { trash: [], label: [], denyLabels: true };
globalThis.imMailbox = calls;
SenderIcons.prototype.list = async () => ({});
SavedMailboxMonitor.prototype.start = () => {};
SavedMailboxMonitor.prototype.refresh = () => {};
Object.assign(GoogleGmailService.prototype, {
  status() {
    return {
      provider: "google",
      email: current,
      flow: "idle",
      configured: true,
      connected: true,
      readStateSupported: true,
      connectionRevision: revision,
      googleAccounts: accounts.map((email) => ({
        email,
        active: email === current,
      })),
    };
  },
  senderAccounts() {
    return accounts;
  },
  async switchTo(email) {
    if (!accounts.includes(email)) throw new Error("unknown account");
    current = email;
    revision++;
    this.onChange(email);
  },
  async inbox() {
    return structuredClone(mail.get(current));
  },
  async sent() {
    return [];
  },
  async readMessage(id) {
    const message = mail.get(current).find((row) => row.id === id);
    if (!message) throw new Error("no such message");
    const body = "For " + current + " only";
    return {
      ...message,
      body,
      htmlBody:
        '<article><img src="https://images.example.invalid/sample.png" alt="Product &amp; order details" width="20" height="12"><img alt="Tracking" src="https://images.example.invalid/tiny.png" width="1" height="1"><img alt="Embedded image" src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" width="1" height="1"><p>' +
        body +
        "</p>" +
        "<p>Longer newsletter text.</p>".repeat(72) +
        "</article>",
    };
  },
  async setUnread(id, unread) {
    const row = mail.get(current).find((row) => row.id === id);
    row.unread = unread;
    return { id, unread };
  },
  async setUnreadMany(ids, unread) {
    calls.label.push([...ids]);
    if (calls.denyLabels) {
      calls.denyLabels = false;
      throw new Error("Offline label failure");
    }
    for (const id of ids) await this.setUnread(id, unread);
    return { ids, unread };
  },
  async deleteMessages(ids) {
    calls.trash.push({ account: current, ids: [...ids] });
    const confirmed = ids.slice(0, 1);
    mail.set(
      current,
      mail.get(current).filter((row) => !confirmed.includes(row.id)),
    );
    return { ids: confirmed };
  },
  async close() {},
});
