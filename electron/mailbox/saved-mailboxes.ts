import {
  countRecentUnread,
  type InboxMessage,
} from "../../shared/mail/gmail.js";

type SavedMailbox = {
  id: string;
  email: string;
  check(): Promise<InboxMessage[]>;
};

/** Independent checks keep a slow or expired account from blocking other inboxes. */
export class SavedMailboxMonitor {
  private entries = new Map<
    string,
    {
      email: string;
      unread?: number;
      running: boolean;
      pending: boolean;
    }
  >();
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private accounts: () => SavedMailbox[],
    private received: (
      email: string,
      messages: InboxMessage[],
      id: string,
    ) => void,
    private changed: () => void,
  ) {}

  get unreadByAccount() {
    return Object.fromEntries(
      [...this.entries].flatMap(([id, account]) =>
        account.unread === undefined ? [] : [[id, account.unread]],
      ),
    );
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.refresh(), 30_000).unref();
    this.refresh();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.entries.clear();
  }

  refresh(id?: string) {
    if (!this.timer) return;
    const accounts = this.accounts();
    const ids = new Set(accounts.map((account) => account.id));
    let removed = false;
    for (const key of this.entries.keys()) {
      if (!ids.has(key)) removed = this.entries.delete(key) || removed;
    }
    if (removed) this.changed();
    for (const account of accounts) {
      const entry = this.entries.get(account.id) ?? {
        email: account.email,
        running: false,
        pending: false,
      };
      this.entries.set(account.id, entry);
      if (id && id !== account.id) continue;
      if (entry.running) {
        // An event during a scan may refer to changes newer than its results.
        if (id) entry.pending = true;
        continue;
      }
      entry.running = true;
      void Promise.resolve()
        .then(() => account.check())
        .then((messages) => {
          if (this.entries.get(account.id) !== entry) return;
          const unread = countRecentUnread(messages);
          if (entry.unread !== unread) {
            entry.unread = unread;
            this.changed();
          }
          this.received(entry.email, messages, account.id);
        })
        .catch(() => {
          // A failed check keeps the last confirmed count. The next event or poll retries.
        })
        .finally(() => {
          entry.running = false;
          if (entry.pending && this.entries.get(account.id) === entry) {
            entry.pending = false;
            this.refresh(account.id);
          }
        });
    }
  }
}
