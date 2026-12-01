import {
  emptyMailbox,
  mailTimestamp,
  recentMailboxLimit,
  type GmailStatus,
  type InboxMessage,
  type MailboxSnapshot,
} from "../shared/gmail.js";
export { mailTimestamp } from "../shared/gmail.js";

type MailboxSource = {
  status(): GmailStatus;
  inbox(limit: number): Promise<InboxMessage[]>;
  readMessage(id: string): Promise<InboxMessage>;
  setUnread(
    id: string,
    unread: boolean,
  ): Promise<{ id: string; unread: boolean }>;
  /** Optional batched label write; fallback is one call per message. */
  setUnreadMany?(
    ids: string[],
    unread: boolean,
  ): Promise<{ ids: string[]; unread: boolean }>;
  deleteMessage?(id: string): Promise<{ id: string }>;
  /** Optional batched delete so one IMAP/API trip removes several mails. */
  deleteMessages?(ids: string[]): Promise<{ ids: string[] }>;
  /** True when the provider can notify us about mailbox changes. */
  supportsPush?(): boolean;
};
type Options = {
  now?: () => number;
  pollMs?: number;
  schedule?: (work: () => void, delay: number) => ReturnType<typeof setTimeout>;
  cancel?: (timer: ReturnType<typeof setTimeout>) => void;
  onReadStateChanged?: () => void;
  /** Optional durable cache so already-read mail is not fetched twice. */
  cache?: {
    read(account: string, id: string): InboxMessage | undefined;
    write(account: string, id: string, message: InboxMessage): void;
    /** Durable list metadata makes the inbox usable while its first refresh runs. */
    readMailbox?(account: string): InboxMessage[] | undefined;
    writeMailbox?(account: string, messages: InboxMessage[]): void;
  };
};
/** Progressive inbox windows; the shared poller only ever asks for the current size. */
export const mailboxLimits = [recentMailboxLimit, 50, 100, 200] as const;
export const defaultMailboxLimit = mailboxLimits[0];
/** RAM-only metadata cache. One shared poller for every page; no auto-send or model calls. */
export class MailboxSync {
  private externalMessages = new Map<string, InboxMessage>();
  registerSearch(messages: InboxMessage[]) {
    this.connectionChanged();
    for (const message of messages)
      this.externalMessages.set(message.id, message);
    while (this.externalMessages.size > 2000)
      this.externalMessages.delete(this.externalMessages.keys().next().value!);
  }
  private state = emptyMailbox();
  private key = "";
  private accountEmail = "";
  private sourceConnected = false;
  private epoch = 0;
  private started = false;
  private timer?: ReturnType<typeof setTimeout>;
  private flight?: Promise<MailboxSnapshot>;
  private known = new Set<string>();
  private pendingNew = new Set<string>();
  private baseline = false;
  private newest = 0;
  private failures = 0;
  private labelRevision = 0;
  private labels = new Map<string, number>();
  private cachedBodies = new Map<string, InboxMessage>();
  private cacheLimit = 40;
  private limit: number = defaultMailboxLimit;
  private mutations = new Map<
    string,
    { unread: boolean; promise: Promise<unknown> }
  >();
  private now: () => number;
  private pollMs: number;
  private schedule: NonNullable<Options["schedule"]>;
  private cancel: NonNullable<Options["cancel"]>;
  private cache?: Options["cache"];
  private onReadStateChanged?: Options["onReadStateChanged"];
  constructor(
    private source: MailboxSource,
    private changed: (state: MailboxSnapshot) => void,
    private notify: (count: number) => void,
    options: Options = {},
  ) {
    this.now = options.now || Date.now;
    // Prefer provider push notifications. Providers without push (such as the
    // Codex Gmail adapter) use a one-minute safety poll. Push-capable providers
    // stop polling after the initial sync and refresh only on events.
    this.pollMs = options.pollMs || 60000;
    this.schedule = options.schedule || setTimeout;
    this.cancel = options.cancel || clearTimeout;
    this.cache = options.cache;
    this.onReadStateChanged = options.onReadStateChanged;
    this.state.pollSeconds = this.pollMs / 1000;
  }
  snapshot() {
    return structuredClone(this.state);
  }
  private publish() {
    this.state.revision++;
    this.state.searchReadStates = Object.fromEntries(
      [...this.externalMessages].map(([id, message]) => [id, message.unread]),
    );
    this.state.updatingIds = [...this.mutations.keys()];
    this.state.newCount = this.pendingNew.size;
    this.state.limit = this.limit;
    this.changed(this.snapshot());
  }
  private clearTimer() {
    if (this.timer !== undefined) this.cancel(this.timer);
    this.timer = undefined;
  }
  private later(delay: number) {
    this.clearTimer();
    if (this.started && this.key) {
      // Push-capable providers are event-driven: after the initial sync, do
      // not query the provider again while there is no mailbox event. A
      // provider connection failure must call connectionChanged() so the
      // initial recovery sync can be scheduled again.
      if (delay > 0 && !this.failures && this.source.supportsPush?.()) return;
      const effectiveDelay = delay;
      this.timer = this.schedule(() => {
        this.timer = undefined;
        void this.refresh();
      }, effectiveDelay);
    }
  }
  start() {
    this.started = true;
    this.connectionChanged();
  }
  stop() {
    this.started = false;
    this.epoch++;
    this.clearTimer();
  }
  connectionChanged() {
    const status = this.source.status();
    // A switching provider already knows the target address before its IMAP or
    // OAuth connection finishes. Restore that mailbox's saved list at once,
    // rather than replacing the reader with a disconnected screen.
    const account = status.email || "";
    const connected = status.connected && !!account;
    const key = account ? `${account}:${status.connectionRevision || 0}` : "";
    if (key === this.key) {
      const justConnected = connected && !this.sourceConnected;
      this.sourceConnected = connected;
      if (justConnected) this.later(0);
      else if (
        connected && !this.flight && this.timer === undefined &&
        !this.source.supportsPush?.()
      )
        this.later(this.pollMs);
      return;
    }
    // A reconnect of the same mailbox only bumps the revision. Its mail is
    // still valid, so keeping it avoids an empty-inbox flash and keeps delete
    // and read-state actions usable while the provider reconnects.
    const sameAccount = !!account && account === this.accountEmail;
    this.key = key;
    this.accountEmail = account;
    this.sourceConnected = connected;
    this.epoch++;
    this.clearTimer();
    this.flight = undefined;
    this.pendingNew.clear();
    this.mutations.clear();
    this.cachedBodies.clear();
    this.externalMessages.clear();
    this.failures = 0;
    if (sameAccount) {
      this.state = {
        ...this.state,
        account,
        syncing: false,
        pollSeconds: this.pollMs / 1000,
      };
    } else {
      this.known.clear();
      this.labels.clear();
      this.baseline = false;
      this.newest = 0;
      this.limit = defaultMailboxLimit;
      // Render the last known list immediately after an app restart. A fresh
      // sync still starts in the background, so this cache never substitutes
      // for checking the server or receiving new-mail notifications.
      const cached = account
        ? (this.cache?.readMailbox?.(account) ?? []).slice(0, this.limit)
        : [];
      for (const row of cached) {
        this.known.add(row.id);
        this.newest = Math.max(this.newest, mailTimestamp(row.date));
      }
      this.baseline = cached.length > 0;
      this.state = {
        ...emptyMailbox(),
        revision: this.state.revision,
        account: account || undefined,
        messages: cached,
        hasMore: cached.length >= this.limit,
        pollSeconds: this.pollMs / 1000,
        limit: this.limit,
      };
    }
    this.publish();
    // The saved list can be shown immediately, but still needs reconciliation
    // even when the provider is already listening for future push events.
    if (connected) this.later(0);
  }
  refresh(): Promise<MailboxSnapshot> {
    this.connectionChanged();
    if (!this.key) return Promise.resolve(this.snapshot());
    if (this.flight) return this.flight;
    this.clearTimer();
    const epoch = this.epoch,
      labelRevision = this.labelRevision;
    this.state.syncing = true;
    this.publish();
    const flight = (async () => {
      try {
        const rows = await Promise.resolve().then(() =>
          this.source.inbox(this.limit),
        );
        if (epoch !== this.epoch) return this.snapshot();
        const ids = new Set<string>();
        const serverMessages = rows
          .filter((row) => !ids.has(row.id) && !!ids.add(row.id))
          .slice(0, this.limit)
          .map((row) => {
            const { body: _body, ...metadata } = row;
            const previous = this.state.messages.find((m) => m.id === row.id);
            // A poll started before a confirmed label change may return an older label snapshot.
            return previous && (this.labels.get(row.id) || 0) > labelRevision
              ? { ...metadata, unread: previous.unread }
              : metadata;
          });
        const messages = serverMessages;
        const fresh = this.baseline
          ? messages.slice(0, recentMailboxLimit).filter(
              (row) =>
                row.unread &&
                !this.known.has(row.id) &&
                (!mailTimestamp(row.date) ||
                  !this.newest ||
                  mailTimestamp(row.date) >= this.newest),
            )
          : [];
        for (const row of messages) {
          this.known.add(row.id);
          this.newest = Math.max(this.newest, mailTimestamp(row.date));
        }
        while (this.known.size > 1000) {
          const first = this.known.values().next().value!;
          this.known.delete(first);
          this.labels.delete(first);
        }
        const unread = new Set(messages.filter((row) => row.unread).map((row) => row.id));
        for (const id of this.pendingNew)
          if (!unread.has(id)) this.pendingNew.delete(id);
        for (const row of fresh) this.pendingNew.add(row.id);
        this.baseline = true;
        this.state.messages = messages;
        for (const row of serverMessages) {
          const search = this.externalMessages.get(row.id);
          if (search && search.unread !== row.unread)
            this.externalMessages.set(row.id, { ...search, unread: row.unread });
        }
        this.cache?.writeMailbox?.(this.accountEmail, messages);
        // A full window means the provider may hold older mail beyond it.
        this.state.hasMore = serverMessages.length >= this.limit;
        this.state.lastSyncedAt = new Date(this.now()).toISOString();
        this.state.error = undefined;
        this.failures = 0;
        if (fresh.length) {
          try {
            this.notify(fresh.length);
          } catch {
            /* Desktop notification availability must not break syncing. */
          }
        }
      } catch {
        if (epoch === this.epoch) {
          this.state.error = "同步暂未完成，将稍后重试；当前邮件内容已保留。";
          this.failures++;
        }
      } finally {
        if (epoch === this.epoch) {
          this.flight = undefined;
          this.state.syncing = false;
          this.publish();
          this.later(Math.min(this.pollMs * 2 ** this.failures, 1800000));
        }
      }
      return this.snapshot();
    })();
    this.flight = flight;
    return flight;
  }
  dismissNew() {
    this.pendingNew.clear();
    this.publish();
  }
  /** Widen the inbox window by one step without losing current mail. */
  async loadMore(): Promise<MailboxSnapshot> {
    this.connectionChanged();
    if (!this.key) return this.snapshot();
    const next = mailboxLimits.find((size) => size > this.limit);
    if (!next) return this.snapshot();
    // Let an in-flight poll finish so two windows never race for the same epoch.
    if (this.flight) await this.flight.catch(() => {});
    if (this.limit >= next) return this.snapshot();
    this.limit = next;
    this.publish();
    return this.refresh();
  }
  private applyLabels(ids: string[], unread: boolean) {
    const keys = new Set(ids);
    for (const id of ids) {
      this.labels.set(id, ++this.labelRevision);
      if (!unread) this.pendingNew.delete(id);
      const row = this.externalMessages.get(id);
      if (row) this.externalMessages.set(id, { ...row, unread });
    }
    let changed = false;
    this.state.messages = this.state.messages.map((row) => {
      if (!keys.has(row.id) || row.unread === unread) return row;
      changed = true;
      return { ...row, unread };
    });
    if (changed && this.accountEmail) {
      try {
        this.cache?.writeMailbox?.(this.accountEmail, this.state.messages);
      } catch {
        /* A cache write failure must not turn a confirmed label into a failed write. */
      }
    }
    this.publish();
    this.onReadStateChanged?.();
  }
  /** Mark many messages in one provider call; the UI shows one pending sweep. */
  async setUnreadMany(values: string[], unread: boolean) {
    this.connectionChanged();
    if (!this.key) throw new Error("邮箱尚未连接，请连接后再修改邮件状态");
    const ids = [...new Set(values)];
    if (!ids.length) return { ids, unread };
    if (!ids.every((id) => this.loaded(id)))
      throw new Error("这些邮件已不在收件箱中，请刷新后重试");
    if (ids.some((id) => this.mutations.has(id)))
      throw new Error("这些邮件状态正在同步，请稍候");
    const epoch = this.epoch;
    const promise: Promise<{ ids: string[]; unread: boolean }> =
      Promise.resolve()
        .then(async () => {
          if (this.source.setUnreadMany)
            return await this.source.setUnreadMany(ids, unread);
          await Promise.all(ids.map((id) => this.source.setUnread(id, unread)));
          return { ids, unread };
        })
        .then(() => {
          if (epoch !== this.epoch)
            throw new Error("邮箱连接已变化，请重新同步");
          if (this.state.error?.startsWith("正文已读取，但已读状态同步未完成"))
            this.state.error = undefined;
          this.applyLabels(ids, unread);
          return { ids, unread };
        })
        .finally(() => {
          if (epoch === this.epoch) {
            let cleared = false;
            for (const id of ids)
              if (this.mutations.get(id)?.promise === promise) {
                this.mutations.delete(id);
                cleared = true;
              }
            if (cleared) this.publish();
          }
        });
    for (const id of ids) this.mutations.set(id, { unread, promise });
    this.publish();
    return promise;
  }
  async setUnread(id: string, unread: boolean) {
    this.connectionChanged();
    if (!this.key) throw new Error("邮箱尚未连接，请连接后再修改邮件状态");
    if (!this.loaded(id))
      throw new Error("这封邮件已不在收件箱中，请刷新后重试");
    const existing = this.mutations.get(id);
    if (existing) {
      if (existing.unread === unread) {
        await existing.promise;
        return { id, unread };
      }
      throw new Error("该邮件状态正在同步，请稍候");
    }
    const epoch = this.epoch;
    const promise = Promise.resolve()
      .then(() => this.source.setUnread(id, unread))
      .then((result) => {
        if (epoch !== this.epoch) throw new Error("邮箱连接已变化，请重新同步");
        if (this.state.error?.startsWith("正文已读取，但已读状态同步未完成"))
          this.state.error = undefined;
        this.applyLabels([id], result.unread);
        return result;
      })
      .finally(() => {
        if (
          epoch === this.epoch &&
          this.mutations.get(id)?.promise === promise
        ) {
          this.mutations.delete(id);
          this.publish();
        }
      });
    this.mutations.set(id, { unread, promise });
    this.publish();
    return promise;
  }
  private rememberBody(message: InboxMessage) {
    this.cachedBodies.delete(message.id);
    this.cachedBodies.set(message.id, message);
    while (this.cachedBodies.size > this.cacheLimit)
      this.cachedBodies.delete(this.cachedBodies.keys().next().value!);
  }
  private takeBody(id: string): InboxMessage | undefined {
    const hit = this.cachedBodies.get(id);
    if (!hit) return undefined;
    // Refresh recency order for the LRU window.
    this.cachedBodies.delete(id);
    this.cachedBodies.set(id, hit);
    return structuredClone(hit);
  }
  /** Cached body lookup for reply drafts; never touches the provider or labels. */
  peek(id: string): InboxMessage | undefined {
    const hit = this.takeBody(id);
    if (hit) return hit;
    const account = this.state.account || "";
    if (!account || !this.cache) return undefined;
    try {
      const stored = this.cache.read(account, id);
      if (!stored) return undefined;
      this.rememberBody(stored);
      return structuredClone(stored);
    } catch {
      /* A damaged cache must never block reading mail. */
      return undefined;
    }
  }
  /** True when the id belongs to the mail the reader is currently showing. */
  private loaded(id: string) {
    if (this.externalMessages.has(id)) return true;
    return (
      this.known.has(id) || this.state.messages.some((row) => row.id === id)
    );
  }
  async delete(id: string): Promise<{ id: string }> {
    const result = await this.deleteMany([id]);
    return { id: result.ids[0] ?? id };
  }
  /** Delete several mails at once; one provider trip per channel when supported. */
  async deleteMany(ids: string[]): Promise<{ ids: string[] }> {
    this.connectionChanged();
    if (!this.key) throw new Error("邮箱尚未连接，请连接后再删除邮件");
    if (!this.source.deleteMessage && !this.source.deleteMessages)
      throw new Error("当前邮箱通道不支持删除邮件");
    const unique = [...new Set(ids)];
    if (!unique.length) return { ids: [] };
    // Sent mail is listed from the provider directly, so the inbox snapshot
    // cannot vouch for it; the provider validates the id itself.
    const batch = this.source.deleteMessages
      ? await this.source.deleteMessages(unique)
      : { ids: [] as string[] };
    const done = new Set(batch.ids);
    const failed: string[] = [];
    let firstError: unknown;
    for (const id of unique) {
      if (done.has(id)) continue;
      try {
        await this.source.deleteMessage!(id);
        done.add(id);
      } catch (error) {
        firstError ??= error;
        failed.push(id);
      }
    }
    const removed = [...done];
    if (removed.length) {
      const gone = new Set(removed);
      this.state.messages = this.state.messages.filter(
        (row) => !gone.has(row.id),
      );
      for (const id of removed) {
        this.known.delete(id);
        this.pendingNew.delete(id);
        this.cachedBodies.delete(id);
      }
      this.publish();
      this.onReadStateChanged?.();
    }
    // A single failed delete keeps the provider's own explanation.
    if (!removed.length && firstError) throw firstError;
    if (failed.length && removed.length < unique.length)
      throw new Error(
        `已删除 ${removed.length} 封，还有 ${failed.length} 封删除失败，请重试`,
      );
    return { ids: removed };
  }
  async read(id: string): Promise<InboxMessage> {
    this.connectionChanged();
    if (!this.key) throw new Error("请先连接 Gmail");
    const epoch = this.epoch,
      labelRevision = this.labels.get(id),
      account = this.state.account || "";
    // Reopening a mail must not hit the provider again or re-download its body.
    let message = this.peek(id);
    const fromCache = !!message;
    if (!message) {
      const fetched = await this.source.readMessage(id);
      if (epoch !== this.epoch)
        throw new Error("邮箱连接已变化，请重新选择邮件");
      message = fetched;
      this.rememberBody(fetched);
      if (account && this.cache) {
        try {
          this.cache.write(account, id, fetched);
        } catch {
          /* Caching is an optimisation; never fail a read because of it. */
        }
      }
    }
    const current = this.state.messages.find((row) => row.id === id);
    const search = this.externalMessages.get(id);
    const known = current ?? search;
    // Prefer current metadata over a cached body or a label changed during the fetch.
    if (known && (fromCache || this.labels.get(id) !== labelRevision))
      message = { ...message, unread: known.unread };
    if (
      (current && current.unread !== message.unread) ||
      (search && search.unread !== message.unread)
    )
      this.applyLabels([id], message.unread);
    if (message.unread && this.source.status().readStateSupported) {
      // Body is returned immediately; the confirmed label update follows via snapshot events.
      void this.setUnread(id, false).catch(() => {
        if (epoch === this.epoch) {
          this.state.error =
            "正文已读取，但已读状态同步未完成；请刷新核查或重试标记。";
          this.publish();
        }
      });
    }
    return message;
  }
}
