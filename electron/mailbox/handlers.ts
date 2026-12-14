import { z } from "zod";
import { mailSearchSchema } from "../../shared/mail/search.js";
import {
  mailboxCacheKey,
  requireMailboxContext,
  type GmailStatus,
  type InboxMessage,
  type MailboxSnapshot,
} from "../../shared/mail/gmail.js";
import {
  gmailMessageIdSchema,
  gmailDeleteBatchSchema,
  gmailReadStateSchema,
  gmailReadStateBatchSchema,
  senderIconRequestSchema,
} from "../../shared/validation.js";
import type { Store } from "../store.js";
import type { MailboxSync } from "./mailbox-sync.js";
import type { SenderIcons } from "./sender-icons.js";
import type { QQMailService } from "./qq-mail.js";
import type { GoogleGmailService } from "./google-gmail.js";

type Dependencies = {
  handle: (channel: string, fn: (data: unknown) => unknown) => void;
  mailbox: MailboxSync;
  activeMailboxSource: () => QQMailService | GoogleGmailService;
  status: () => GmailStatus;
  currentMailboxId: () => string | undefined;
  collectMailboxReplies: (
    email: string,
    messages: InboxMessage[],
    id?: string,
  ) => void;
  collectMailboxSent: (email: string, messages: InboxMessage[]) => void;
  store: Pick<
    Store,
    "mailboxSnapshot" | "saveMailboxSnapshot" | "removeMailboxSnapshot"
  >;
  senderIcons: SenderIcons;
  mailboxSnapshot: () => MailboxSnapshot;
};
const request = z
  .object({ context: z.string().min(1).max(2048), payload: z.unknown() })
  .strict();

export function registerMailboxHandlers({
  handle,
  mailbox,
  status,
  activeMailboxSource,
  currentMailboxId,
  collectMailboxReplies,
  collectMailboxSent,
  store,
  senderIcons,
  mailboxSnapshot,
}: Dependencies) {
  const scoped = (channel: string, fn: (payload: unknown) => unknown) =>
    handle(channel, (data) => {
      const { context, payload } = request.parse(data);
      requireMailboxContext(status(), context);
      return fn(payload);
    });
  scoped("gmail:search", async (data) => {
    const source = activeMailboxSource(),
      identity = source.status();
    const query = mailSearchSchema.parse(data);
    const result = await source.search(query);
    if (
      activeMailboxSource() !== source ||
      source.status().email !== identity.email ||
      source.status().connectionRevision !== identity.connectionRevision
    )
      throw new Error("邮箱已切换，请重新搜索");
    mailbox.registerSearch(result.messages);
    if (identity.email && query.folder === "inbox")
      collectMailboxReplies(
        identity.email,
        result.messages,
        currentMailboxId(),
      );
    if (identity.email && query.folder === "sent")
      collectMailboxSent(identity.email, result.messages);
    return result;
  });
  const sentIdentity = () => {
    const source = activeMailboxSource();
    const identity = status();
    return {
      source,
      account: identity.email,
      revision: identity.connectionRevision,
      key: identity.email ? `sent:${mailboxCacheKey(identity)}` : undefined,
    };
  };
  let sentVersion = 0;
  let sentFlight:
    | { key: string; version: number; result: Promise<InboxMessage[]> }
    | undefined;
  handle("gmail:sent-cache", () => {
    const { key } = sentIdentity();
    return key ? (store.mailboxSnapshot(key) ?? []) : [];
  });
  handle("gmail:sent", () => {
    const identity = sentIdentity();
    if (!identity.key) return identity.source.sent(20);
    const key = `${identity.key}:${identity.revision}`;
    const version = sentVersion;
    if (sentFlight?.key === key && sentFlight.version === version)
      return sentFlight.result;
    const result = identity.source
      .sent(20)
      .then((messages) => {
        const current = sentIdentity();
        if (
          current.key !== identity.key ||
          current.revision !== identity.revision ||
          current.source !== identity.source
        )
          throw new Error("邮箱已切换，请重新打开已发送邮件");
        if (version === sentVersion && identity.key) {
          try {
            store.saveMailboxSnapshot(identity.key, messages);
          } catch {}
          if (identity.account) collectMailboxSent(identity.account, messages);
        }
        return version === sentVersion
          ? messages
          : ((store.mailboxSnapshot(identity.key!) as
              InboxMessage[] | undefined) ?? []);
      })
      .finally(() => {
        if (sentFlight?.result === result) sentFlight = undefined;
      });
    sentFlight = { key, version, result };
    return result;
  });
  const forgetSent = (key: string | undefined, ids: readonly string[]) => {
    if (!key) return;
    sentVersion++;
    const removed = new Set(ids);
    const cached = store.mailboxSnapshot(key) as InboxMessage[] | undefined;
    if (cached)
      store.saveMailboxSnapshot(
        key,
        cached.filter((mail) => !removed.has(mail.id)),
      );
  };
  handle("gmail:more", async () => {
    await mailbox.loadMore();
    return mailboxSnapshot();
  });
  handle("gmail:sender-icons", (data) =>
    senderIcons.list(senderIconRequestSchema.parse(data)),
  );
  scoped("gmail:read", (data) =>
    mailbox.read(gmailMessageIdSchema.parse(data)),
  );
  scoped("gmail:delete-many", async (data) => {
    const { key } = sentIdentity();
    const result = await mailbox.deleteMany(gmailDeleteBatchSchema.parse(data));
    try {
      forgetSent(key, result.ids);
    } catch {
      if (key) store.removeMailboxSnapshot(key);
    }
    return result;
  });
  scoped("gmail:set-unread", (data) => {
    const { id, unread } = gmailReadStateSchema.parse(data);
    return mailbox.setUnread(id, unread);
  });
  scoped("gmail:set-unread-many", (data) => {
    const { ids, unread } = gmailReadStateBatchSchema.parse(data);
    return mailbox.setUnreadMany(ids, unread);
  });
}
