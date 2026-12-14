import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { imapId } from "../electron/mailbox/imap-identity.js";
import type { ImapFlow } from "imapflow";
import { QQMailService } from "../electron/mailbox/qq-mail.js";
import { emptyState } from "../shared/domain.js";

for (const [provider, host] of [
  ["qq", "smtp.qq.com"],
  ["fastmail", "smtp.fastmail.com"],
  ["zoho", "smtp.zoho.com"],
]) {
  test(`${provider} only reports read-state success after fetching matching IMAP flags`, async () => {
    const state = emptyState();
    Object.assign(state.settings, {
      smtpHost: host,
      smtpUser: "owner@example.com",
      smtpPasswordSet: true,
    });
    const secrets = new Map([["smtp", "app-password"]]);
    const clients: EventEmitter[] = [];
    const flags = new Map([
      [10, new Set<string>()],
      [11, new Set<string>()],
    ]);
    let accept = false;
    let apply = false;
    let fetches = 0;
    let changes = 0;
    function storeFlags(uids: number[], values: string[], unread: boolean) {
      assert.deepEqual(values, ["\\Seen"]);
      if (apply) {
        for (const uid of uids)
          flags.set(uid, new Set(unread ? [] : ["\\seen"]));
      }
      return accept;
    }
    const service = new QQMailService(
      {
        get: () => state,
        mutate: (fn) => fn(state),
        secret: (id) => secrets.get(id),
        setSecret: (id, value) => {
          secrets.set(id, value);
        },
        deleteSecret: (id) => {
          secrets.delete(id);
        },
      },
      () => {},
      () => {
        changes++;
      },
      () => {
        const client = new EventEmitter();
        clients.push(client);
        return Object.assign(client, {
          usable: true,
          mailbox: { path: "INBOX", uidValidity: 10n },
          connect: async () => {},
          getMailboxLock: async () => ({ release() {} }),
          mailboxOpen: async () => {},
          idle: async () => {},
          close() {},
          messageFlagsAdd: async (uids: number[], values: string[]) =>
            storeFlags(uids, values, false),
          messageFlagsRemove: async (uids: number[], values: string[]) =>
            storeFlags(uids, values, true),
          fetchAll: async (uids: number[]) => {
            fetches++;
            assert.ok(uids.length > 0);
            return uids.flatMap((uid) =>
              flags.has(uid) ? [{ uid, flags: flags.get(uid) }] : [],
            );
          },
        }) as unknown as ReturnType<
          NonNullable<ConstructorParameters<typeof QQMailService>[3]>
        >;
      },
    );
    try {
      await service.connect();
      const id = (uid: number) =>
        imapId(provider, state.settings.smtpUser, "inbox", uid, {
          path: "INBOX",
          uidValidity: 10n,
        } as ImapFlow["mailbox"]);
      const first = id(10),
        second = id(11);
      await assert.rejects(service.setUnread(first, false), /未接受/);
      assert.equal(fetches, 0);
      accept = true;
      await assert.rejects(service.setUnread(first, false), /未确认/);
      apply = true;
      assert.deepEqual(await service.setUnreadMany([first, second], false), {
        ids: [first, second],
        unread: false,
      });
      assert.equal(fetches, 2);
      assert.deepEqual(await service.setUnread(first, true), {
        id: first,
        unread: true,
      });
      clients[1].emit("flags");
      assert.equal(changes, 1);
    } finally {
      service.disconnect();
    }
  });
}

test("a saved IMAP inbox checks and receives IDLE updates using its own account", async () => {
  const state = emptyState();
  Object.assign(state.settings, {
    smtpHost: "smtp.qq.com",
    smtpUser: "active@qq.com",
    smtpPasswordSet: true,
  });
  const clients: EventEmitter[] = [];
  let events = 0;
  const service = new QQMailService(
    {
      get: () => state,
      secret: (key) =>
        key === "mail-account:second" ? "saved-secret" : "active-secret",
      mutate: () => {
        throw new Error("background check changed settings");
      },
      setSecret: () => {
        throw new Error("background check wrote credentials");
      },
      deleteSecret: () => {
        throw new Error("background check deleted credentials");
      },
    },
    () => {},
    () => {
      events++;
    },
    (options) => {
      assert.ok(options);
      assert.equal(options.host, "imap.zoho.com");
      assert.deepEqual(options.auth, {
        user: "second@example.com",
        pass: "saved-secret",
      });
      const client = new EventEmitter();
      clients.push(client);
      return Object.assign(client, {
        usable: true,
        mailbox: { path: "INBOX", uidValidity: 10n },
        connect: async () => {},
        getMailboxLock: async () => ({ release() {} }),
        mailboxOpen: async () => {},
        idle: async () => {},
        close() {},
        search: async (query: { all?: boolean }) => {
          assert.deepEqual(query, { all: true });
          return [80];
        },
        fetchAll: async () => [{ uid: 80, flags: new Set(["\\Seen"]) }],
      }) as unknown as ReturnType<
        NonNullable<ConstructorParameters<typeof QQMailService>[3]>
      >;
    },
    undefined,
    {
      id: "second",
      kind: "smtp",
      smtpHost: "smtp.zoho.com",
      smtpUser: "second@example.com",
      smtpPort: 465,
      smtpSecure: true,
      smtpPasswordSet: true,
    },
  );
  try {
    const result = await service.checkSavedInbox(true);
    assert.equal(result[0].unread, false);
    assert.match(result[0].id, /^zoho-inbox-80-[a-f0-9]{24}$/);
    await new Promise<void>((resolve) => setImmediate(resolve));
    clients[1].emit("exists");
    assert.equal(events, 1);
    assert.equal(state.settings.smtpUser, "active@qq.com");
  } finally {
    service.close();
  }
});

test("IMAP socket errors stay within the inbox and recover without changing the send queue", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100_000 });
  const state = emptyState();
  Object.assign(state.settings, {
    smtpHost: "smtp.qq.com",
    smtpUser: "owner@qq.com",
    smtpPasswordSet: true,
  });
  const clients: EventEmitter[] = [];
  const timeout = Object.assign(new Error("Socket timeout"), {
    code: "ETIMEOUT",
  });
  let failSearch = false;
  let notices = 0;
  const service = new QQMailService(
    {
      get: () => state,
      secret: () => "app-password",
      mutate: (fn) => fn(state),
      setSecret: () => {},
      deleteSecret: () => {},
    },
    () => {
      notices++;
    },
    undefined,
    () => {
      const client = new EventEmitter();
      clients.push(client);
      return Object.assign(client, {
        usable: true,
        mailbox: { path: "INBOX", uidValidity: 10n },
        connect: async () => {},
        getMailboxLock: async () => ({ release() {} }),
        mailboxOpen: async () => {},
        idle: async () => {},
        close: () => client.emit("close"),
        search: async () => {
          if (failSearch) {
            client.emit("error", timeout);
            client.emit("close");
            throw new Error("Connection closed");
          }
          return [];
        },
      }) as unknown as ReturnType<
        NonNullable<ConstructorParameters<typeof QQMailService>[3]>
      >;
    },
  );
  try {
    await service.connect();
    assert.equal(service.supportsPush(), true);
    state.queuePaused = false;
    state.manualQueuePaused = false;
    const previousNotices = notices;

    clients[1].emit("error", timeout);
    clients[1].emit("close");
    assert.equal(service.supportsPush(), false);
    assert.equal(notices, previousNotices + 1);

    failSearch = true;
    await assert.rejects(service.inbox(), /收件服务器连接超时/);
    failSearch = false;
    assert.deepEqual(await service.inbox(), []);
    assert.equal(clients.length, 3);
    t.mock.timers.tick(30_000);
    assert.deepEqual(await service.inbox(), []);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(clients.length, 4);
    assert.equal(service.supportsPush(), true);
    assert.equal(state.queuePaused, false);
    assert.equal(state.manualQueuePaused, false);
  } finally {
    service.close();
  }
});
