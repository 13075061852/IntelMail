import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { QQMailService } from "../electron/qq-mail.js";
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
    const flags = new Map([[10, new Set<string>()], [11, new Set<string>()]]);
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
        setSecret: (id, value) => { secrets.set(id, value); },
        deleteSecret: (id) => { secrets.delete(id); },
      },
      () => {},
      () => { changes++; },
      () => {
        const client = new EventEmitter();
        clients.push(client);
        return Object.assign(client, {
          usable: true,
          mailbox: { path: "INBOX" },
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
        }) as unknown as ReturnType<NonNullable<ConstructorParameters<typeof QQMailService>[3]>>;
      },
    );
    try {
      await service.connect();
      const first = `${provider}-inbox-10`;
      const second = `${provider}-inbox-11`;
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
      assert.deepEqual(await service.setUnread(first, true), { id: first, unread: true });
      clients[1].emit("flags");
      assert.equal(changes, 1);
    } finally {
      service.disconnect();
    }
  });
}
