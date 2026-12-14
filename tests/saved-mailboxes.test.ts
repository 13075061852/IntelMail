import assert from "node:assert/strict";
import { test } from "node:test";
import { SavedMailboxMonitor } from "../electron/mailbox/saved-mailboxes.js";
import { recentMailboxLimit, type InboxMessage } from "../shared/mail/gmail.js";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const inbox = (unread: number, olderUnread = 0): InboxMessage[] =>
  Array.from({ length: recentMailboxLimit + olderUnread }, (_, i) => ({
    id: String(i),
    from: "sender@example.com",
    date: "",
    snippet: "",
    subject: "",
    unread: i < unread || i >= recentMailboxLimit,
  }));

test("saved inbox checks run independently and coalesce changes during a scan", async () => {
  const received: string[] = [];
  let release!: (value: InboxMessage[]) => void;
  let firstChecks = 0;
  let secondUnread = 3;
  let offline = false;
  const accounts = [
    {
      id: "first",
      email: "first@example.com",
      check: () =>
        ++firstChecks === 1
          ? new Promise<InboxMessage[]>((resolve) => {
              release = resolve;
            })
          : Promise.resolve(inbox(2)),
    },
    {
      id: "second",
      email: "second@example.com",
      check: async () => {
        if (offline) throw new Error("network unavailable");
        return inbox(secondUnread, 434);
      },
    },
  ];
  const monitor = new SavedMailboxMonitor(
    () => accounts,
    (email, _messages, id) => {
      received.push(`${id}:${email}`);
    },
    () => {},
  );
  try {
    monitor.start();
    await settle();
    assert.deepEqual(monitor.unreadByAccount, { second: 3 });
    monitor.refresh("first");
    monitor.refresh("first");
    assert.equal(firstChecks, 1);
    release(inbox(1));
    await settle();
    assert.equal(firstChecks, 2);
    assert.deepEqual(monitor.unreadByAccount, { first: 2, second: 3 });
    assert.equal(received[0], "second:second@example.com");
    offline = true;
    monitor.refresh("second");
    await settle();
    assert.equal(monitor.unreadByAccount.second, 3);
    offline = false;
    secondUnread = 0;
    monitor.refresh("second");
    await settle();
    assert.equal(monitor.unreadByAccount.second, 0);
    accounts.pop();
    monitor.refresh();
    assert.deepEqual(monitor.unreadByAccount, { first: 2 });
  } finally {
    monitor.stop();
  }
});
