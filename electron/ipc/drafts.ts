import { emailAddress, type CustomerReply } from "../../shared/workspace.js";
import { z } from "zod";
import type { GoogleGmailService } from "../mailbox/google-gmail.js";
import type { QQMailService } from "../mailbox/qq-mail.js";
import type { Store } from "../store.js";
import type { Mailer } from "../mailer.js";
import type { MailDrafts } from "../mail/drafts.js";
import {
  mailboxStorageKey,
  sameMessage,
  type InboxMessage,
  type MailboxAccountStatus,
} from "../../shared/mail/gmail.js";
import {
  mailDraftActionSchema,
  customerReplyRequestSchema,
} from "../../shared/validation.js";
import type { GmailStatus } from "../../shared/mail/gmail.js";
import { findRow } from "../../shared/state-edit.js";
import type { Register } from "./router.js";

type Dependencies = {
  handle: Register;
  store: Store;
  mailer: Mailer;
  mailDrafts: MailDrafts;
  googleGmail: GoogleGmailService;
  activeMailboxSource: () => GoogleGmailService | QQMailService;
  mailboxSource: {
    status: () => GmailStatus & { mailboxAccounts: MailboxAccountStatus[] };
  };
  currentMailboxId: () => string | undefined;
  imapFor: (id: string) => QQMailService;
};

export function registerDrafts({
  handle,
  store,
  mailer,
  mailDrafts,
  googleGmail,
  activeMailboxSource,
  mailboxSource,
  currentMailboxId,
  imapFor,
}: Dependencies) {
  handle("mail:drafts", () => mailDrafts.list());
  const findCustomerReply = ({
    customerId,
    account,
    messageId,
  }: {
    customerId?: string;
    account: string;
    messageId: string;
  }) =>
    store
      .snapshot()
      .customerReplies?.find(
        (row) =>
          (!customerId || row.customerId === customerId) &&
          emailAddress(row.account) === emailAddress(account) &&
          row.message.id === messageId,
      );
  const readCustomerReply = async (reply: CustomerReply) => {
    if (reply.message.body !== undefined) return reply.message;
    const address = emailAddress(reply.account);
    const id = reply.message.id;
    const accounts = mailboxSource
      .status()
      .mailboxAccounts.filter((item) => emailAddress(item.email) === address);
    const provider = /^(qq|zoho|fastmail)-/.exec(id)?.[1];
    const account = reply.mailboxId
      ? accounts.find((item) => item.id === reply.mailboxId)
      : (accounts.find((item) =>
          provider
            ? item.provider === provider
            : item.id === reply.senderAccountId,
        ) ?? accounts.find((item) => !provider && item.provider === "google"));
    if (!account) throw new Error("收件邮箱已断开，请重新连接此邮箱");
    const cacheKey = mailboxStorageKey(account.id, account.email);
    const saved = store.mailBody(cacheKey, id);
    if (saved) {
      try {
        const parsed = JSON.parse(saved) as InboxMessage;
        if (
          parsed.body !== undefined &&
          parsed.messageId &&
          sameMessage(reply.message, parsed)
        )
          return { ...parsed, unread: reply.message.unread };
      } catch {}
    }
    const message =
      account.provider === "google"
        ? await googleGmail.readMessage(id, address)
        : await imapFor(account.id).readMessage(id);
    if (!sameMessage(reply.message, message))
      throw new Error("邮件已变化，请重新同步邮箱");
    store.saveMailBody(cacheKey, id, JSON.stringify(message));
    store.mutate((state) => {
      const stored = findRow(
        state.customerReplies ?? [],
        (row) =>
          row.customerId === reply.customerId &&
          row.account === reply.account &&
          row.message.id === id,
      );
      if (stored)
        stored.message = { ...message, unread: stored.message.unread };
    });
    return message;
  };
  handle("mail:customer-reply", (data) => {
    const reply = findCustomerReply(customerReplyRequestSchema.parse(data));
    if (!reply) throw new Error("找不到这封客户回复，请刷新后重试");
    return readCustomerReply(reply);
  });
  handle("mail:customer-link", async (data) => {
    const request = customerReplyRequestSchema.parse(data);
    const address = emailAddress(request.account);
    const existing =
      findCustomerReply(request) ??
      findCustomerReply({ ...request, customerId: undefined });
    const source = activeMailboxSource();
    const status = source.status();
    const mailboxId = currentMailboxId();
    if (!existing && (!status.email || emailAddress(status.email) !== address))
      throw new Error("邮箱已切换，请重新选择邮件");
    const message =
      existing?.message ?? (await source.readMessage(request.messageId));
    if (
      !existing &&
      (activeMailboxSource() !== source ||
        source.status().email !== status.email ||
        source.status().connectionRevision !== status.connectionRevision ||
        currentMailboxId() !== mailboxId)
    )
      throw new Error("邮箱已切换，请重新选择邮件");
    store.mutate((state) => {
      if (
        !findRow(
          state.customers,
          (customer) => customer.id === request.customerId,
        )
      )
        throw new Error("客户已不存在");
      const row = findRow(
        state.customerReplies ?? [],
        (reply) =>
          emailAddress(reply.account) === address &&
          reply.message.id === message.id,
      );
      if (row) {
        if (row.customerId !== request.customerId) {
          row.customerId = request.customerId;
          delete row.sendRecordId;
        }
      } else
        (state.customerReplies ??= []).push({
          customerId: request.customerId,
          account: address,
          mailboxId,
          message,
        });
    });
  });
  handle("mail:timeline-sent", async (data) => {
    const { customerId, sendRecordId } = z
      .object({
        customerId: z.string().min(1).max(100),
        sendRecordId: z.string().min(1).max(500),
      })
      .strict()
      .parse(data);
    const record = store
      .snapshot()
      .sendRecords?.find(
        (row) => row.id === sendRecordId && row.customerId === customerId,
      );
    if (!record) throw new Error("找不到此发信记录");
    if (record.body || !record.mailboxSynced || !record.providerMessageId)
      return record.body;
    const address = emailAddress(record.from);
    const available = mailboxSource
      .status()
      .mailboxAccounts.filter(
        (account) => emailAddress(account.email) === address,
      );
    const provider = /^(qq|zoho|fastmail)-/.exec(record.providerMessageId)?.[1];
    const account = available.find((item) =>
      provider ? item.provider === provider : item.provider === "google",
    );
    if (!account) throw new Error("原发件邮箱已断开，请重新连接后读取正文");
    const message =
      account.provider === "google"
        ? await googleGmail.readMessage(record.providerMessageId, address)
        : await imapFor(account.id).readMessage(record.providerMessageId);
    if (
      message.id !== record.providerMessageId ||
      (record.internetMessageId &&
        record.internetMessageId.replace(/^<|>$/g, "") !==
          message.messageId?.replace(/^<|>$/g, ""))
    )
      throw new Error("发件记录与邮件内容不匹配，请重新同步");
    const body = message.body || "";
    if (body || message.attachmentNames?.length)
      store.mutate((state) => {
        const saved = findRow(
          state.sendRecords ?? [],
          (row) => row.id === record.id && row.customerId === customerId,
        );
        if (saved && !saved.body)
          Object.assign(saved, {
            body,
            attachmentNames: message.attachmentNames,
          });
      });
    return body;
  });
  handle("mail:draft-action", async (data) => {
    if (store.snapshot().demo)
      throw new Error("请先退出示例空间，再操作本机草稿");
    const action = mailDraftActionSchema.parse(data);
    if (action.type === "archive") return mailDrafts.archive(action);
    if (action.type === "follow-up") {
      const state = store.snapshot();
      const customer = state.customers.find(
        (row) => row.id === action.customerId,
      );
      const record = state.sendRecords?.find(
        (row) =>
          row.id === action.sendRecordId &&
          row.customerId === action.customerId &&
          row.status === "sent",
      );
      if (
        !customer ||
        customer.blocked ||
        !record ||
        !record.from ||
        emailAddress(record.to) !== emailAddress(customer.email)
      )
        throw new Error("这条发信记录无法创建跟进草稿，请检查客户和收件地址");
      return mailDrafts.save(
        {
          type: "save",
          account: emailAddress(record.from),
          to: emailAddress(record.to),
          subject: (/^\s*re\s*:/i.test(record.subject)
            ? record.subject
            : `Re: ${record.subject}`
          )
            .replace(/[\r\n]/g, " ")
            .slice(0, 300),
          body: "",
        },
        {
          customerId: customer.id,
          sendRecordId: record.id,
          senderAccountId: record.senderAccountId,
          internetMessageId:
            record.internetMessageId ||
            (/^<[^\s<>]+@[^\s<>]+>$/.test(record.id) ? record.id : undefined),
          threadId: record.threadId,
        },
      );
    }
    if (action.type === "resolve") return mailDrafts.resolve(action);
    if (action.type === "save") return mailDrafts.save(action);
    if (action.type === "forward")
      return mailDrafts.forward(action.messageId, action.account);
    if (action.type === "reply") {
      const reply = findCustomerReply(action);
      if (reply) {
        const available = mailer
          .senderAccounts()
          .filter(
            (sender) =>
              emailAddress(sender.email) === emailAddress(reply.account),
          );
        const sender = reply.senderAccountId
          ? available.find((item) => item.id === reply.senderAccountId)
          : (available.find((item) => item.id === reply.mailboxId) ??
            available[0]);
        if (!sender)
          throw new Error("原发件账号不可用，请重新连接该邮箱后再回复");
        return mailDrafts.createReply(
          reply.account,
          await readCustomerReply(reply),
          reply.customerId,
          sender.id,
        );
      }
      if (action.customerId)
        throw new Error("找不到这封客户回复，请刷新后重试");
      return mailDrafts.reply(action.messageId, action.account);
    }
    if (action.type === "approve")
      return mailDrafts.approve(action.id, action.version);
    if (action.type === "send-now")
      return mailDrafts.sendNow(action, (id, version) =>
        mailer.sendDraft(id, version),
      );
    if (action.type === "send")
      return mailer.sendDraft(action.id, action.version);
    throw new Error("不支持的邮件操作");
  });
}
