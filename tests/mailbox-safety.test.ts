import { test } from "node:test";
import assert from "node:assert/strict";
import type { ImapFlow } from "imapflow";
import { MailboxSync } from "../electron/mailbox/mailbox-sync.js";
import { imapId, checkImapId } from "../electron/mailbox/imap-identity.js";
import { moveToTrash, trashFolder } from "../electron/mailbox/trash.js";
import {
  mailboxContext,
  requireMailboxContext,
  type GmailStatus,
  type InboxMessage,
} from "../shared/mail/gmail.js";

function row(id: string, messageId = id): InboxMessage {
  return {
    id,
    messageId,
    subject: id,
    date: "",
    from: "sender@example.com",
    unread: false,
    snippet: "",
  };
}
function fixture() {
  const status: GmailStatus = {
    email: "test@example.com",
    provider: "zoho",
    connected: true,
    configured: true,
    flow: "idle",
    connectionRevision: 1,
  };
  const source: ConstructorParameters<typeof MailboxSync>[0] = {
    status: () => status,
    inbox: async () => [row("a"), row("b")],
    readMessage: async (id) => ({ ...row(id), body: "fresh" }),
    setUnread: async (id, unread) => ({ id, unread }),
  };
  const cache = new Map<string, InboxMessage>();
  let snapshot: InboxMessage[] = [];
  const sync = new MailboxSync(
    source,
    () => {},
    () => {},
    {
      cache: {
        read: (_, id) => cache.get(id),
        write: (_, id, msg) => {
          cache.set(id, msg);
        },
        writeMailbox: (_, messages) => {
          snapshot = messages;
        },
        remove: (_, ids) => {
          for (const id of ids) cache.delete(id);
        },
      },
    },
  );
  return { sync, source, status, cache, snapshot: () => snapshot };
}

test("a stale confirmation cannot write through another account, provider or reconnect", async () => {
  const { source, status, sync } = fixture();
  await sync.refresh();
  const context = mailboxContext(status);
  requireMailboxContext(status, context);
  for (const change of [
    { email: "second@example.com" },
    { provider: "google" as const },
    { connectionRevision: 2 },
  ])
    assert.throws(
      () => requireMailboxContext({ ...status, ...change }, context),
      /切换/,
    );
  const requested: string[] = [];
  source.deleteMessages = async () => {
    status.email = "second@example.com";
    return { ids: ["a"] };
  };
  source.deleteMessage = async (id) => {
    requested.push(id);
    return { id };
  };
  await assert.rejects(sync.deleteMany(["a", "b"]), /切换/);
  assert.deepEqual(requested, []);
  assert.equal(sync.snapshot().account, status.email);
});

test("when deleting one by one an account switch stops the loop before the next call", async () => {
  const { source, status, sync } = fixture();
  const requests: string[] = [];
  source.deleteMessage = async (id) => {
    requests.push(id);
    status.connectionRevision = 2;
    return { id };
  };
  await sync.refresh();
  await assert.rejects(sync.deleteMany(["a", "b"]), /切换/);
  assert.deepEqual(requests, ["a"]);
});
test("a partial move clears only confirmed mail across lists, search and durable cache, without replay", async () => {
  const { source, cache, sync, snapshot } = fixture();
  let singles = 0;
  source.deleteMessages = async () => ({ ids: ["a", "a", "unrelated"] });
  source.deleteMessage = async (id) => {
    singles++;
    return { id };
  };
  await sync.refresh();
  sync.registerSearch([row("a"), row("b")]);
  await sync.read("a");
  await sync.read("b");
  const result = await sync.deleteMany(["a", "b", "a"]);
  assert.deepEqual(result.ids, ["a"]);
  assert.equal(singles, 0);
  assert.deepEqual(
    snapshot().map((m) => m.id),
    ["b"],
  );
  assert.deepEqual(sync.snapshot().searchReadStates, { b: false });
  assert.deepEqual([...cache.keys()], ["b"]);
  assert.equal(sync.peek("a"), undefined);
  await assert.rejects(sync.delete("b"), /未确认/);
});
test("inbox refresh and body read started before a move cannot resurrect it", async () => {
  const { source, sync, cache } = fixture();
  await sync.refresh();
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  source.inbox = async () => {
    await pending;
    return [row("a"), row("b")];
  };
  source.readMessage = async (id) => {
    await pending;
    return { ...row(id), body: "stale" };
  };
  source.deleteMessages = async (ids) => ({ ids });
  const poll = sync.refresh(),
    read = sync.read("a");
  await sync.delete("a");
  finish();
  await poll;
  await assert.rejects(read, /变化/);
  assert.equal(cache.has("a"), false);
  assert.deepEqual(
    sync.snapshot().messages.map((m) => m.id),
    ["b"],
  );
});
test("a different Message-ID invalidates both memory and disk and a mismatched server response", async () => {
  const { source, sync, cache } = fixture();
  await sync.refresh();
  await sync.read("a");
  source.inbox = async () => [row("a", "next")];
  await sync.refresh();
  assert.equal(sync.peek("a"), undefined);
  await assert.rejects(sync.read("a"), /变化/);
  source.readMessage = async () => ({
    ...row("a", "<next>"),
    body: "new mail",
  });
  assert.equal((await sync.read("a")).body, "new mail");
  assert.equal(cache.get("a")?.body, "new mail");
});
test("read labels queued in a microtask stay with the mailbox that requested them", async () => {
  const { source, status, sync } = fixture();
  let calls = 0;
  source.setUnread = async (id, unread) => {
    calls++;
    return { id, unread };
  };
  await sync.refresh();
  const write = sync.setUnread("a", true);
  status.email = "second@example.com";
  await assert.rejects(write, /切换/);
  assert.equal(calls, 0);
});

test("IMAP identity changes with mailbox owner, folder path or UIDVALIDITY", () => {
  const box = (uidValidity = 5n, path = "INBOX") =>
    ({ uidValidity, path }) as ImapFlow["mailbox"];
  const email = "first@example.com",
    id = imapId("qq", email, "inbox", 17, box());
  assert.equal(checkImapId(id, "qq", email.toUpperCase(), box()), 17);
  assert.throws(() => checkImapId(id, "zoho", email, box()), /失效/);
  assert.throws(() => checkImapId("qq-inbox-17", "qq", email, box()), /失效/);
  assert.throws(
    () => checkImapId(id, "qq", "second@example.com", box()),
    /变化/,
  );
  assert.throws(() => checkImapId(id, "qq", email, box(6n)), /变化/);
  assert.throws(() => checkImapId(id, "qq", email, box(5n, "archive")), /变化/);
  assert.throws(() => imapId("qq", email, "inbox", 17, box(0n)), /未提供/);
});
test("IMAP never falls back to expunge and only reports a confirmed move", async () => {
  let moved = 0;
  const capabilities = new Map<string, boolean>();
  const boxes = [{ specialUse: "\\Trash", path: "回收站" }];
  const client = {
    capabilities,
    mailbox: { path: "INBOX" },
    list: async () => boxes,
    messageMove: async (uid: number, destination: string) => {
      moved++;
      return uid === 1 ? { uidMap: new Map([[uid, 2]]), destination } : false;
    },
    fetchOne: async (uid: number) => ({ uid }),
    messageDelete: () => assert.fail("must not expunge"),
  } as unknown as ImapFlow;
  await assert.rejects(trashFolder(client), /不支持/);
  capabilities.set("MOVE", true);
  const path = await trashFolder(client);
  assert.equal(path, "回收站");
  assert.equal(await moveToTrash(client, 1, path), true);
  assert.equal(await moveToTrash(client, 2, path), false);
  boxes.pop();
  await assert.rejects(trashFolder(client), /无法确认/);
  assert.equal(moved, 2);
});

test("only confirmed label changes apply, including overlapping reads", async () => {
  const { source, sync } = fixture();
  await sync.refresh();
  source.setUnreadMany = async () => ({ ids: ["a", "unknown"], unread: true });
  const batch = sync.setUnreadMany(["a", "b"], true);
  const other = sync.setUnread("b", true);
  await assert.rejects(other, /未确认/);
  assert.deepEqual((await batch).ids, ["a"]);
  assert.deepEqual(
    sync.snapshot().messages.map((row) => row.unread),
    [true, false],
  );
  source.setUnread = async () => ({ id: "wrong", unread: true });
  await assert.rejects(sync.setUnread("b", true), /未确认/);
  delete source.setUnreadMany;
  source.setUnread = async (id, unread) => {
    if (id === "b") throw new Error("later");
    return { id, unread };
  };
  assert.deepEqual((await sync.setUnreadMany(["a", "b"], false)).ids, ["a"]);
});
