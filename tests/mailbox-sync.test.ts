import { test } from "node:test";
import assert from "node:assert/strict";
import { MailboxSync, mailTimestamp } from "../electron/mailbox/mailbox-sync";
import {
  gmailDeleteBatchSchema,
  gmailReadStateSchema,
} from "../shared/validation";
import type {
  GmailStatus,
  InboxMessage,
  MailboxSnapshot,
} from "../shared/mail/gmail";
const row = (
  id: string,
  date = "2026-11-12T10:00:00Z",
  unread = true,
): InboxMessage => ({
  id,
  date,
  unread,
  from: "sender@example.com",
  subject: id,
  snippet: "preview",
});
const deferred = <T>() => {
  let resolve!: (v: T) => void, reject!: (e: Error) => void;
  const promise = new Promise<T>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  return { promise, resolve, reject };
};
async function eventually(check: () => boolean) {
  for (let i = 0; i < 50; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 1));
  }
  assert.ok(check(), "condition did not settle");
}
type BodyCache = {
  read(account: string, id: string): InboxMessage | undefined;
  write(account: string, id: string, message: InboxMessage): void;
  readMailbox?(account: string): InboxMessage[] | undefined;
  writeMailbox?(account: string, messages: InboxMessage[]): void;
};
function fixture(cache?: BodyCache) {
  let status: GmailStatus = {
    configured: true,
    connected: true,
    email: "fixture@example.com",
    flow: "idle",
    readStateSupported: true,
    connectionRevision: 1,
  };
  let rows = [row("first")],
    clock = Date.parse("2026-11-12T10:01:00Z"),
    calls = 0,
    reads = 0,
    mutations = 0,
    deletes = 0,
    deleteBatches = 0,
    batches = 0;
  let push = false;
  const limits: number[] = [];
  let readInbox = async () => structuredClone(rows),
    changeLabel = async (id: string, unread: boolean) => {
      rows = rows.map((r) => (r.id === id ? { ...r, unread } : r));
      return { id, unread };
    };
  const notifications: number[] = [],
    events: MailboxSnapshot[] = [],
    timers = new Map<number, { work: () => void; delay: number }>();
  let timerId = 0;
  const sync = new MailboxSync(
    {
      status: () => status,
      supportsPush: () => push,
      inbox: (limit: number) => {
        calls++;
        limits.push(limit);
        return readInbox();
      },
      readMessage: async (id) => {
        reads++;
        return { ...rows.find((r) => r.id === id)!, body: "Readable body" };
      },
      setUnread: (id, unread) => {
        mutations++;
        return changeLabel(id, unread);
      },
      deleteMessage: async (id: string) => {
        deletes++;
        rows = rows.filter((r) => r.id !== id);
        return { id };
      },
      deleteMessages: async (ids: string[]) => {
        deleteBatches++;
        deletes += ids.length;
        rows = rows.filter((r) => !ids.includes(r.id));
        return { ids };
      },
      setUnreadMany: async (ids: string[], unread: boolean) => {
        batches++;
        rows = rows.map((r) => (ids.includes(r.id) ? { ...r, unread } : r));
        return { ids, unread };
      },
    },
    (s) => events.push(s),
    (n) => notifications.push(n),
    {
      now: () => clock,
      schedule: (work, delay) => {
        const id = ++timerId;
        timers.set(id, { work, delay });
        return id as any;
      },
      cancel: (id) => {
        timers.delete(id as any);
      },
      ...(cache ? { cache } : {}),
    },
  );
  sync.start();
  return {
    sync,
    notifications,
    events,
    timers,
    get calls() {
      return calls;
    },
    get mutations() {
      return mutations;
    },
    get deletes() {
      return deletes;
    },
    get deleteBatches() {
      return deleteBatches;
    },
    get batches() {
      return batches;
    },
    get reads() {
      return reads;
    },
    get limits() {
      return limits;
    },
    setRows: (v: InboxMessage[]) => {
      rows = v;
    },
    setStatus: (v: Partial<GmailStatus>) => {
      status = { ...status, ...v };
    },
    setPush: (enabled: boolean) => {
      push = enabled;
    },
    setInbox: (fn: typeof readInbox) => {
      readInbox = fn;
    },
    setMutation: (fn: typeof changeLabel) => {
      changeLabel = fn;
    },
    advance: () => {
      clock += 30000;
    },
  };
}
test("initial shared sync seeds a baseline without falsely notifying about existing mail", async () => {
  const f = fixture();
  assert.equal([...f.timers.values()][0].delay, 0);
  await f.sync.refresh();
  assert.equal(f.sync.snapshot().messages.length, 1);
  assert.equal(f.sync.snapshot().account, "fixture@example.com");
  assert.equal(f.sync.snapshot().newCount, 0);
  assert.equal(f.notifications.length, 0);
  assert.equal([...f.timers.values()][0].delay, 60000);
  assert.ok(f.sync.snapshot().lastSyncedAt);
  f.sync.stop();
});
test("new arrivals are notified once, acknowledgeable, and old messages entering the twenty-mail window are not new mail", async () => {
  const f = fixture();
  await f.sync.refresh();
  f.advance();
  f.setRows([
    row("new", "2026-11-12T10:02:00Z"),
    row("first"),
    row("older", "2026-11-11T10:00:00Z"),
  ]);
  await f.sync.refresh();
  assert.deepEqual(f.notifications, [1]);
  assert.equal(f.sync.snapshot().newCount, 1);
  await f.sync.refresh();
  assert.deepEqual(f.notifications, [1]);
  f.sync.dismissNew();
  assert.equal(f.sync.snapshot().newCount, 0);
  f.sync.stop();
});
test("manual and scheduled sync share one in-flight request", async () => {
  const f = fixture(),
    pending = deferred<InboxMessage[]>();
  f.setInbox(() => pending.promise);
  const first = f.sync.refresh(),
    second = f.sync.refresh();
  assert.equal(first, second);
  await eventually(() => f.calls === 1);
  pending.resolve([row("first")]);
  await first;
  assert.equal(f.calls, 1);
  assert.equal(f.sync.snapshot().syncing, false);
  f.sync.stop();
});
test("new-mail reminders exclude already-read arrivals and clear after read confirmation or removal", async () => {
  const f = fixture();
  try {
    await f.sync.refresh();
    f.setRows([
      row("read-on-phone", "2026-11-12T10:03:00Z", false),
      row("removed-later", "2026-11-12T10:02:00Z"),
      row("marked-later", "2026-11-12T10:01:00Z"),
    ]);
    await f.sync.refresh();
    assert.deepEqual(f.notifications, [2]);
    assert.equal(f.sync.snapshot().newCount, 2);
    await f.sync.setUnreadMany(["marked-later"], false);
    assert.equal(f.sync.snapshot().newCount, 1);
    f.setRows([
      row("read-on-phone", "2026-11-12T10:03:00Z", false),
      row("marked-later", "2026-11-12T10:01:00Z", false),
    ]);
    await f.sync.refresh();
    assert.equal(f.sync.snapshot().newCount, 0);
    assert.ok(f.sync.snapshot().messages.every((message) => !message.unread));
  } finally {
    f.sync.stop();
  }
});
test("sync failure keeps previous content and success time and backs off; recovery restores interval", async () => {
  const f = fixture();
  await f.sync.refresh();
  const before = f.sync.snapshot();
  f.setInbox(async () => {
    throw new Error("sensitive provider message");
  });
  await f.sync.refresh();
  assert.deepEqual(f.sync.snapshot().messages, before.messages);
  assert.equal(f.sync.snapshot().lastSyncedAt, before.lastSyncedAt);
  assert.ok(!f.sync.snapshot().error?.includes("sensitive"));
  assert.equal([...f.timers.values()][0].delay, 120000);
  f.setInbox(async () => [row("first")]);
  await f.sync.refresh();
  assert.equal(f.sync.snapshot().error, undefined);
  assert.equal([...f.timers.values()][0].delay, 60000);
  f.sync.stop();
});
test("an old account poll can never populate a newly connected mailbox or send false notifications", async () => {
  const f = fixture(),
    pending = deferred<InboxMessage[]>();
  f.setInbox(() => pending.promise);
  const old = f.sync.refresh();
  await eventually(() => f.calls === 1);
  f.setStatus({ email: "other@example.com", connectionRevision: 2 });
  f.sync.connectionChanged();
  f.setInbox(async () => [row("other-mail")]);
  await f.sync.refresh();
  pending.resolve([row("private-old-mail")]);
  await old;
  assert.equal(f.sync.snapshot().account, "other@example.com");
  assert.deepEqual(
    f.sync.snapshot().messages.map((r) => r.id),
    ["other-mail"],
  );
  assert.equal(f.notifications.length, 0);
  f.sync.stop();
});
test("an older poll cannot revert a newly confirmed read label", async () => {
  const f = fixture();
  await f.sync.refresh();
  const pending = deferred<InboxMessage[]>();
  f.setInbox(() => pending.promise);
  const poll = f.sync.refresh();
  await eventually(() => f.calls === 2);
  await f.sync.setUnread("first", false);
  pending.resolve([row("first", undefined, true)]);
  await poll;
  assert.equal(f.sync.snapshot().messages[0].unread, false);
  f.sync.stop();
});
test("opening mail returns body immediately while the read label waits for remote confirmation", async () => {
  const f = fixture();
  await f.sync.refresh();
  const pending = deferred<{ id: string; unread: boolean }>();
  f.setMutation(() => pending.promise);
  const mail = await f.sync.read("first");
  assert.equal(mail.body, "Readable body");
  assert.equal(mail.unread, true);
  assert.equal(f.sync.snapshot().messages[0].unread, true);
  assert.deepEqual(f.sync.snapshot().updatingIds, ["first"]);
  pending.resolve({ id: "first", unread: false });
  await eventually(() => f.sync.snapshot().updatingIds.length === 0);
  assert.equal(f.sync.snapshot().messages[0].unread, false);
  f.sync.stop();
});
test("failed read-state sync never changes the displayed server label or hides the body", async () => {
  const f = fixture();
  await f.sync.refresh();
  f.setMutation(async () => {
    throw new Error("unavailable");
  });
  const mail = await f.sync.read("first");
  assert.equal(mail.body, "Readable body");
  await eventually(() => !!f.sync.snapshot().error);
  assert.equal(f.sync.snapshot().messages[0].unread, true);
  f.sync.stop();
});
test("rapid repeat opens coalesce label writes; missing permission does not fake local read status", async () => {
  const f = fixture();
  await f.sync.refresh();
  const pending = deferred<{ id: string; unread: boolean }>();
  f.setMutation(() => pending.promise);
  await Promise.all([f.sync.read("first"), f.sync.read("first")]);
  assert.equal(f.mutations, 1);
  pending.resolve({ id: "first", unread: false });
  await eventually(() => f.sync.snapshot().updatingIds.length === 0);
  f.setStatus({ readStateSupported: false });
  f.setRows([row("first", undefined, true)]);
  await f.sync.refresh();
  await f.sync.read("first");
  assert.equal(f.mutations, 1);
  assert.equal(f.sync.snapshot().messages[0].unread, true);
  f.sync.stop();
});
test("read-state IPC accepts only one validated ID and boolean; no arbitrary labels, deletion, or batch operation", () => {
  assert.equal(
    gmailReadStateSchema.safeParse({ id: "message1", unread: false }).success,
    true,
  );
  for (const value of [
    { id: "../secret", unread: false },
    { id: "message1", unread: "false" },
    { id: "message1", unread: false, add_labels: ["TRASH"] },
    { message_ids: ["one", "two"], unread: false },
  ])
    assert.equal(gmailReadStateSchema.safeParse(value).success, false);
  assert.equal(mailTimestamp("1731405600"), 1731405600000);
  assert.equal(mailTimestamp("unknown"), 0);
});

test("bulk delete IPC accepts only validated mail ids in a bounded batch", () => {
  assert.equal(gmailDeleteBatchSchema.safeParse(["qq-inbox-1"]).success, true);
  assert.equal(
    gmailDeleteBatchSchema.safeParse(["gmail-1", "gmail-2"]).success,
    true,
  );
  for (const value of [
    [],
    ["../secret"],
    ["id", "id with space"],
    Array.from({ length: 201 }, (_, i) => `m${i}`),
    { ids: ["one"] },
  ])
    assert.equal(gmailDeleteBatchSchema.safeParse(value).success, false);
});
test("reopening a mail reuses the cached body instead of calling the provider again", async () => {
  const f = fixture();
  await f.sync.refresh();
  assert.equal((await f.sync.read("first")).body, "Readable body");
  assert.equal(f.reads, 1);
  await eventually(() => f.sync.snapshot().messages[0].unread === false);
  const again = await f.sync.read("first");
  assert.equal(again.body, "Readable body");
  assert.equal(again.unread, false);
  assert.equal(f.reads, 1);
  assert.equal(f.mutations, 1);
  f.sync.stop();
});
test("a durable cache serves already-read mail after a restart without provider access", async () => {
  const stored = new Map<string, InboxMessage>();
  const cache: BodyCache = {
    read: (account, id) => stored.get(`${account}:${id}`),
    write: (account, id, message) => {
      stored.set(`${account}:${id}`, message);
    },
  };
  const before = fixture(cache);
  await before.sync.refresh();
  await before.sync.read("first");
  before.sync.stop();
  assert.equal(stored.size, 1);
  const after = fixture(cache);
  await after.sync.refresh();
  assert.equal((await after.sync.read("first")).body, "Readable body");
  assert.equal(after.reads, 0);
  after.sync.stop();
});
test("a cached mailbox is restored before its new connection completes", async () => {
  const stored = new Map<string, InboxMessage[]>([
    ["other@example.com", [row("remembered")]],
  ]);
  const f = fixture({
    read: () => undefined,
    write: () => {},
    readMailbox: (account) => stored.get(account),
    writeMailbox: (account, messages) => stored.set(account, messages),
  });
  await f.sync.refresh();
  const calls = f.calls;
  f.setStatus({
    email: "other@example.com",
    connected: false,
    connectionRevision: 2,
  });
  f.sync.connectionChanged();
  assert.equal(f.sync.snapshot().account, "other@example.com");
  assert.deepEqual(
    f.sync.snapshot().messages.map((message) => message.id),
    ["remembered"],
  );
  assert.equal(f.calls, calls);
  assert.equal(f.timers.size, 0);
  f.setStatus({ connected: true });
  f.setPush(true);
  f.sync.connectionChanged();
  const initial = [...f.timers.values()][0];
  assert.equal(initial.delay, 0);
  f.setRows([row("remembered", undefined, false)]);
  initial.work();
  await eventually(() => f.sync.snapshot().messages[0].unread === false);
  assert.equal(f.calls, calls + 1);
  f.sync.stop();
});
test("confirmed single and batch labels survive a restart before the next inbox refresh", async () => {
  const snapshots = new Map<string, InboxMessage[]>();
  const cache: BodyCache = {
    read: () => undefined,
    write: () => {},
    readMailbox: (account) => snapshots.get(account),
    writeMailbox: (account, messages) => snapshots.set(account, messages),
  };
  const before = fixture(cache);
  before.setRows([row("first"), row("second"), row("third")]);
  await before.sync.refresh();
  await before.sync.read("first");
  await eventually(() => before.sync.snapshot().updatingIds.length === 0);
  await before.sync.setUnreadMany(["second", "third"], false);
  before.sync.stop();
  const after = fixture(cache);
  assert.equal(after.calls, 0);
  assert.deepEqual(
    after.sync.snapshot().messages.map((message) => message.unread),
    [false, false, false],
  );
  after.sync.stop();
});
test("cached bodies never survive a mailbox switch", async () => {
  const f = fixture();
  await f.sync.refresh();
  await f.sync.read("first");
  assert.equal(f.reads, 1);
  f.setStatus({ email: "other@example.com", connectionRevision: 2 });
  f.sync.connectionChanged();
  await f.sync.refresh();
  await f.sync.read("first");
  assert.equal(f.reads, 2);
  f.sync.stop();
});
test("a broken cache degrades to a provider read instead of failing", async () => {
  const f = fixture({
    read: () => {
      throw new Error("corrupt cache row");
    },
    write: () => {
      throw new Error("disk full");
    },
  });
  await f.sync.refresh();
  const mail = await f.sync.read("first");
  assert.equal(mail.body, "Readable body");
  assert.equal(f.reads, 1);
  f.sync.stop();
});

test("the inbox window starts at the newest twenty and grows on demand", async () => {
  const f = fixture();
  f.setRows(
    Array.from({ length: 20 }, (_, i) =>
      row(
        `m${String(i).padStart(2, "0")}`,
        `2026-11-${String(20 - i).padStart(2, "0")}T10:00:00Z`,
      ),
    ),
  );
  await f.sync.refresh();
  assert.equal(f.sync.snapshot().limit, 20);
  assert.equal(f.sync.snapshot().hasMore, true);
  assert.equal(f.sync.snapshot().messages.length, 20);
  assert.deepEqual(f.limits, [20]);
  await f.sync.loadMore();
  assert.equal(f.sync.snapshot().limit, 50);
  assert.deepEqual(f.limits, [20, 50]);
  await f.sync.loadMore();
  await f.sync.loadMore();
  assert.deepEqual(f.limits, [20, 50, 100, 200]);
  assert.equal(f.sync.snapshot().limit, 200);
  assert.equal(f.sync.snapshot().hasMore, false);
  const before = f.calls;
  await f.sync.loadMore();
  assert.equal(f.calls, before);
  f.sync.stop();
});
test("a smaller inbox never claims there is older mail to load", async () => {
  const f = fixture();
  await f.sync.refresh();
  assert.equal(f.sync.snapshot().hasMore, false);
  assert.equal(f.sync.snapshot().limit, 20);
  f.sync.stop();
});
test("switching accounts resets the window instead of reusing a wide one", async () => {
  const f = fixture();
  f.setRows(
    Array.from({ length: 20 }, (_, i) => row(`m${i}`, "2026-11-12T10:00:00Z")),
  );
  await f.sync.refresh();
  await f.sync.loadMore();
  assert.equal(f.sync.snapshot().limit, 50);
  f.setStatus({ email: "other@example.com", connectionRevision: 2 });
  f.sync.connectionChanged();
  assert.equal(f.sync.snapshot().limit, 20);
  await f.sync.refresh();
  assert.deepEqual(f.limits.slice(-1), [20]);
  f.sync.stop();
});

test("bulk delete removes several mails with one provider trip", async () => {
  const f = fixture();
  f.setRows([row("a"), row("b"), row("c")]);
  await f.sync.refresh();
  const result = await f.sync.deleteMany(["a", "b", "a"]);
  assert.deepEqual(result.ids, ["a", "b"]);
  assert.equal(f.deleteBatches, 1);
  assert.deepEqual(
    f.sync.snapshot().messages.map((mail) => mail.id),
    ["c"],
  );
  f.sync.stop();
});
test("a reconnect of the same mailbox keeps its mail and stays actionable", async () => {
  const f = fixture();
  f.setRows([row("a"), row("b")]);
  await f.sync.refresh();
  // A provider reconnect only bumps the revision; nothing about the mail
  // changed, so the list must not flash empty and delete must still work.
  f.setStatus({ connectionRevision: 2 });
  f.sync.connectionChanged();
  assert.deepEqual(
    f.sync.snapshot().messages.map((mail) => mail.id),
    ["a", "b"],
  );
  const result = await f.sync.setUnread("a", false);
  assert.equal(result.unread, false);
  const removed = await f.sync.delete("b");
  assert.equal(removed.id, "b");
  assert.equal(f.deletes, 1);
  assert.deepEqual(
    f.sync.snapshot().messages.map((mail) => mail.id),
    ["a"],
  );
  // Sent mail is listed from the provider, not the inbox snapshot; deleting it
  // must work even though the mailbox never tracked that id.
  const sent = await f.sync.delete("qq-sent-1");
  assert.equal(sent.id, "qq-sent-1");
  assert.equal(f.deletes, 2);
  f.sync.stop();
});
test("marking many mails read uses one provider call, not one per mail", async () => {
  const f = fixture();
  f.setRows([row("a"), row("b"), row("c")]);
  await f.sync.refresh();
  const result = await f.sync.setUnreadMany(["a", "b", "c", "a"], false);
  assert.deepEqual(result, { ids: ["a", "b", "c"], unread: false });
  assert.equal(f.batches, 1);
  assert.equal(f.mutations, 0);
  assert.deepEqual(
    f.sync.snapshot().messages.map((mail) => mail.unread),
    [false, false, false],
  );
  assert.deepEqual(f.sync.snapshot().updatingIds, []);
  await assert.rejects(
    () => f.sync.setUnreadMany(["unknown"], false),
    /不在收件箱中/,
  );
  f.sync.stop();
});
