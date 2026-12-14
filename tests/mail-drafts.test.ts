import { test } from "node:test";
import assert from "node:assert/strict";
import { MailDrafts, singleReplyAddress } from "../electron/mail/drafts";
import { Mailer } from "../electron/mailer";
import { GmailFailure, type GmailMail } from "../electron/mail/types";
import { emptyState, applyCommand, type AppState } from "../shared/domain";
import { mailDraftActionSchema } from "../shared/validation";
import type { Store } from "../electron/store";
import type { GoogleGmailService } from "../electron/mailbox/google-gmail";
function fixture() {
  const state = emptyState(),
    sent: GmailMail[] = [];
  state.settings.mailTransport = "google-api";
  let email = "fixture@example.com",
    generation = 1;
  let verify = async () => true,
    deliver = async (mail: GmailMail) => {
      sent.push(structuredClone(mail));
      return { id: "fake-sent-id" };
    };
  let parent = async () => ({
    id: "original1",
    from: "Sender <sender@example.com>",
    replyTo: "Replies <reply@example.com>",
    subject: "Original subject",
    snippet: "",
    date: "2026-01-01",
    unread: false,
    body: "Original body",
  });
  const store = {
    get: () => structuredClone(state),
    secret: () => {
      throw new Error("Manual Gmail must not read SMTP credentials");
    },
    mutate: (fn: (s: AppState) => void) => {
      const copy = structuredClone(state);
      fn(copy);
      Object.assign(state, copy);
    },
  } as unknown as Store;
  const gmail = {
    status: () => ({
      configured: true,
      connected: true,
      email,
      connectionRevision: generation,
      flow: "idle",
    }),
    senderAccounts: () => [email],
    verify: () => verify(),
    verifyAccount: () => verify(),
    send: (mail: GmailMail) => deliver(mail),
    sendFrom: (_account: string, mail: GmailMail) => deliver(mail),
    readMessage: () => parent(),
  } as unknown as GoogleGmailService;
  const drafts = new MailDrafts(store, gmail),
    mailer = new Mailer(store, async () => "DIRECT", gmail);
  const save = (body = "Approved body") =>
    drafts.save({
      type: "save",
      account: email,
      to: "recipient@example.com",
      subject: "Manual subject",
      body,
    });
  return {
    state,
    sent,
    drafts,
    mailer,
    store,
    gmail,
    save,
    setAccount: (value: string) => {
      email = value;
      generation++;
    },
    setVerify: (fn: typeof verify) => {
      verify = fn;
    },
    setDelivery: (fn: typeof deliver) => {
      deliver = fn;
    },
    setParent: (fn: typeof parent) => {
      parent = fn;
    },
  };
}

test("manual signature selection survives saving and sends its approved artwork snapshot", async () => {
  const f = fixture();
  const original = "data:image/png;base64,aGVsbG8=";
  f.state.company.personalCardImage = original;
  const draft = f.drafts.save({
    type: "save",
    account: "fixture@example.com",
    to: "recipient@example.com",
    subject: "Hello",
    body: "Body",
    attachPersonalCard: true,
  });
  assert.equal(draft.personalCardImage, original);
  f.drafts.approve(draft.id, draft.version);
  f.state.company.personalCardImage = "data:image/png;base64,bmV3";
  await f.mailer.sendDraft(draft.id, draft.version);
  assert.ok(f.sent[0].html?.includes("cid:"));
  assert.equal(
    Buffer.from(f.sent[0].attachments?.[0]?.content as Uint8Array).toString(
      "base64",
    ),
    "aGVsbG8=",
  );
  assert.ok(f.sent[0].text.includes("TOM ZHANG"));
});
test("manual drafts persist and every edit invalidates approval with optimistic version checks", () => {
  const f = fixture(),
    first = f.save();
  assert.equal(first.status, "draft");
  assert.equal(f.drafts.list()[0].id, first.id);
  f.drafts.approve(first.id, first.version);
  const edited = f.drafts.save({
    type: "save",
    account: first.account,
    id: first.id,
    version: first.version,
    to: first.to,
    subject: first.subject,
    body: "Changed",
  });
  assert.equal(edited.version, 2);
  assert.equal(edited.approvedVersion, undefined);
  assert.equal(edited.status, "draft");
  assert.throws(
    () =>
      f.drafts.save({
        type: "save",
        account: first.account,
        id: first.id,
        version: first.version,
        to: first.to,
        subject: first.subject,
        body: "Stale",
      }),
    /已变化/,
  );
});
test("incomplete drafts can be saved but cannot be approved", () => {
  const f = fixture(),
    d = f.drafts.save({
      type: "save",
      account: "fixture@example.com",
      to: "unfinished",
      subject: "",
      body: "",
    });
  assert.equal(d.status, "draft");
  assert.throws(() => f.drafts.approve(d.id, d.version), /有效的收件/);
});
test("a saved sender can approve new mail without an active inbox", () => {
  const { store, gmail } = fixture();
  const account = "saved-sender@example.com";
  const drafts = new MailDrafts(
    store,
    {
      status: () => ({ configured: true, connected: false, flow: "idle" }),
      readMessage: (id) => gmail.readMessage(id),
    },
    undefined,
    (sender) => sender === account,
  );
  const action = {
    type: "save" as const,
    account,
    to: "website-customer@example.com",
    subject: "Your website inquiry",
    body: "Thank you for reaching out.",
  };
  const draft = drafts.save(action);
  assert.equal(drafts.approve(draft.id, draft.version).status, "approved");
  assert.throws(
    () => drafts.save({ ...action, account: "unknown@example.com" }),
    /请先连接邮箱/,
  );
});
test("reply uses a single validated Reply-To and locks original recipient, subject and parent ID", async () => {
  const f = fixture(),
    d = await f.drafts.reply("original1", "fixture@example.com");
  assert.equal(d.to, "reply@example.com");
  assert.equal(d.subject, "Re: Original subject");
  assert.equal(d.replyMessageId, "original1");
  assert.throws(
    () =>
      f.drafts.save({
        type: "save",
        account: d.account,
        id: d.id,
        version: d.version,
        to: "hidden@example.com",
        subject: d.subject,
        body: "Reply",
      }),
    /保留原/,
  );
  const saved = f.drafts.save({
    type: "save",
    account: d.account,
    id: d.id,
    version: d.version,
    to: d.to,
    subject: d.subject,
    body: "Only new reply text",
  });
  f.drafts.approve(saved.id, saved.version);
  await f.mailer.sendDraft(saved.id, saved.version);
  assert.equal(f.sent[0].replyMessageId, "original1");
  assert.equal(f.sent[0].text, "Only new reply text");
  assert.equal(f.sent[0].to, "reply@example.com");
});
test("a customer reply sends from the original saved account while another inbox is selected", async () => {
  const f = fixture();
  const original = "fixture@example.com";
  const drafts = new MailDrafts(
    f.store,
    {
      status: () => ({
        configured: true,
        connected: true,
        email: "other@example.com",
        flow: "idle",
      }),
      readMessage: async () => {
        throw new Error("wrong inbox");
      },
    },
    undefined,
    (address) => address === original,
  );
  const draft = drafts.createReply(
    original,
    {
      id: "reply1",
      messageId: "<reply1@example.com>",
      threadId: "thread1",
      from: "customer@example.com",
      subject: "Re: Samples",
      date: "2026-01-01",
      snippet: "Can you send samples?",
      unread: true,
    },
    "customer1",
    `google:${original}`,
  );
  const saved = drafts.save({
    type: "save",
    account: original,
    id: draft.id,
    version: draft.version,
    to: draft.to,
    subject: draft.subject,
    body: "Yes, we can.",
  });
  drafts.approve(saved.id, saved.version);
  const sent = await f.mailer.sendDraft(saved.id, saved.version);
  assert.equal(sent.status, "sent");
  assert.equal(f.sent[0].from, original);
  assert.equal(f.sent[0].replyMessageId, "reply1");
  assert.equal(f.sent[0].replyInternetMessageId, "<reply1@example.com>");
  assert.equal(f.state.sendRecords?.[0].customerId, "customer1");
  assert.equal(f.state.sendRecords?.[0].senderAccountId, `google:${original}`);
});
test("reply parser rejects multiple recipients, malformed addresses and header injection", () => {
  assert.equal(
    singleReplyAddress("张三 <person@example.com>"),
    "person@example.com",
  );
  for (const value of [
    "a@example.com,b@example.com",
    "A <a@example.com>, B <b@example.com>",
    "a@example.com, B <b@example.com>",
    "bad\r\nBcc: hidden@example.com",
  ])
    assert.throws(() => singleReplyAddress(value));
});
test("account switches cannot misfile a save or a late reply result", async () => {
  const f = fixture();
  assert.throws(
    () =>
      f.drafts.save({
        type: "save",
        account: "other@example.com",
        to: "a@example.com",
        subject: "x",
        body: "x",
      }),
    /已切换/,
  );
  f.setParent(async () => {
    f.setAccount("other@example.com");
    return {
      id: "original1",
      from: "a@example.com",
      replyTo: "a@example.com",
      subject: "x",
      snippet: "",
      date: "",
      unread: false,
      body: "x",
    };
  });
  await assert.rejects(
    () => f.drafts.reply("original1", "fixture@example.com"),
    /已切换/,
  );
  assert.equal(f.state.mailDrafts, undefined);
});
test("manual sender requires approval, preserves paused queue, sends once and records provider ID", async () => {
  const f = fixture(),
    d = f.save();
  await assert.rejects(() => f.mailer.sendDraft(d.id, d.version), /审核/);
  assert.equal(f.sent.length, 0);
  f.drafts.approve(d.id, d.version);
  const result = await f.mailer.sendDraft(d.id, d.version);
  assert.equal(result.status, "sent");
  assert.equal(result.providerMessageId, "fake-sent-id");
  assert.equal(f.state.queuePaused, true);
  assert.equal(f.sent.length, 1);
  await assert.rejects(() => f.mailer.sendDraft(d.id, d.version));
  assert.equal(f.sent.length, 1);
  assert.throws(
    () =>
      f.drafts.save({
        type: "save",
        account: d.account,
        id: d.id,
        version: d.version,
        to: d.to,
        subject: d.subject,
        body: "Changed after send",
      }),
    /不可再次/,
  );
});
test("editing while identity verification waits cancels the old submission without overwriting the newer draft", async () => {
  const f = fixture(),
    d = f.save();
  f.drafts.approve(d.id, d.version);
  let release!: () => void;
  let verifyEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    verifyEntered = resolve;
  });
  f.setVerify(
    () =>
      new Promise<boolean>((resolve) => {
        release = () => resolve(true);
        verifyEntered();
      }),
  );
  const send = f.mailer.sendDraft(d.id, d.version);
  await entered;
  const newer = f.drafts.save({
    type: "save",
    account: d.account,
    id: d.id,
    version: d.version,
    to: d.to,
    subject: d.subject,
    body: "Newer body",
  });
  release();
  await assert.rejects(() => send, /已变化/);
  assert.equal(f.sent.length, 0);
  assert.equal(f.state.mailDrafts![0].version, newer.version);
  assert.equal(f.state.mailDrafts![0].status, "draft");
});
test("uncertain manual sends leave the queue running, remain immutable and never auto-retry", async () => {
  const f = fixture(),
    d = f.save();
  f.state.queuePaused = false;
  f.setDelivery(async (mail) => {
    f.sent.push(mail);
    throw new GmailFailure("timeout", 503);
  });
  f.drafts.approve(d.id, d.version);
  const result = await f.mailer.sendDraft(d.id, d.version);
  assert.equal(result.status, "uncertain");
  assert.equal(f.state.queuePaused, false);
  assert.equal(result.approvedVersion, undefined);
  assert.throws(() => f.drafts.approve(d.id, d.version), /先编辑/);
  assert.throws(
    () =>
      f.drafts.save({
        type: "save",
        account: d.account,
        id: d.id,
        version: d.version,
        to: d.to,
        subject: d.subject,
        body: "Retry",
      }),
    /不可再次/,
  );
  await f.mailer.tick();
  assert.equal(f.sent.length, 1);
});
test("definite Gmail rejection may be edited but must be saved and approved as a new version", async () => {
  const f = fixture(),
    d = f.save();
  f.setDelivery(async () => {
    throw new GmailFailure("Explicit rejection", 401);
  });
  f.drafts.approve(d.id, d.version);
  assert.equal((await f.mailer.sendDraft(d.id, d.version)).status, "failed");
  assert.throws(() => f.drafts.approve(d.id, d.version), /先编辑/);
  const newer = f.drafts.save({
    type: "save",
    account: d.account,
    id: d.id,
    version: d.version,
    to: d.to,
    subject: d.subject,
    body: "New version",
  });
  assert.equal(newer.version, 2);
  assert.equal(newer.approvedVersion, undefined);
});
test("manual sends share the running lock, interval and daily limit with the customer queue", async () => {
  const f = fixture(),
    one = f.save(),
    two = f.save("Second");
  f.drafts.approve(one.id, one.version);
  f.drafts.approve(two.id, two.version);
  let release!: (v: { id: string }) => void;
  f.setDelivery((mail) => {
    f.sent.push(mail);
    return new Promise((resolve) => {
      release = resolve;
    });
  });
  const first = f.mailer.sendDraft(one.id, one.version);
  for (let i = 0; !release && i < 10; i++) await Promise.resolve();
  await assert.rejects(() => f.mailer.sendDraft(two.id, two.version), /另一封/);
  release({ id: "sent1" });
  await first;
  await assert.rejects(() => f.mailer.sendDraft(two.id, two.version), /间隔/);
  f.state.settings.dailyLimit = 1;
  const restored = new Mailer(f.store, async () => "DIRECT", f.gmail);
  await assert.rejects(() => restored.sendDraft(two.id, two.version));
  assert.equal(f.sent.length, 1);
});
test("demo workspaces cannot send; demo transitions preserve real draft records and send audit", async () => {
  const f = fixture(),
    d = f.save();
  f.drafts.approve(d.id, d.version);
  f.state.demo = true;
  await assert.rejects(() => f.mailer.sendDraft(d.id, d.version), /示例/);
  f.state.demo = false;
  const demo = applyCommand(f.state, { type: "demo" });
  assert.deepEqual(demo.mailDrafts, f.state.mailDrafts);
  const cleared = applyCommand(demo, { type: "clearDemo" });
  assert.deepEqual(cleared.mailDrafts, f.state.mailDrafts);
  assert.deepEqual(cleared.audit, f.state.audit);
});
test("manual sender enforces the shared daily submission limit before calling Gmail", async () => {
  const f = fixture(),
    d = f.save();
  f.drafts.approve(d.id, d.version);
  f.state.settings.dailyLimit = 1;
  f.state.audit.unshift({
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    action: "提交发送",
    detail: "Previous shared submission",
  });
  await assert.rejects(
    () => f.mailer.sendDraft(d.id, d.version),
    /今日发送限额/,
  );
  assert.equal(f.sent.length, 0);
});
test("changing the account during preflight never sends the approved content from another identity", async () => {
  const f = fixture(),
    d = f.save();
  f.drafts.approve(d.id, d.version);
  f.setVerify(async () => {
    f.setAccount("other@example.com");
    return true;
  });
  await assert.rejects(() => f.mailer.sendDraft(d.id, d.version), /已变化/);
  assert.equal(f.sent.length, 0);
});
test("draft IPC exposes no arbitrary send arguments, forged reply linkage, cc/bcc or injected headers", () => {
  const valid = {
    type: "save",
    account: "fixture@example.com",
    to: "recipient@example.com",
    subject: "Subject",
    body: "Body",
  };
  assert.equal(mailDraftActionSchema.safeParse(valid).success, true);
  for (const invalid of [
    { ...valid, cc: "hidden@example.com" },
    { ...valid, replyMessageId: "forged" },
    { ...valid, to: "a@example.com\r\nBcc: b@example.com" },
    { type: "send", to: "a@example.com", subject: "Bypass", body: "Bypass" },
    {
      type: "send",
      id: crypto.randomUUID(),
      version: 1,
      payload: { text: "Bypass" },
    },
  ])
    assert.equal(mailDraftActionSchema.safeParse(invalid).success, false);
});

test("ordinary draft reassignment tracks the new owner without moving old revisions", () => {
  const f = fixture();
  f.state.customers = ["a", "b"].map((id) => ({
    id,
    name: id,
    email: id + "@example.com",
    country: "",
    website: "",
    contact: "",
    industry: "",
    status: "new",
    drafts: [],
    sources: [],
    blocked: false,
  }));
  const first = f.drafts.save({
    type: "save",
    account: "fixture@example.com",
    to: "a@example.com",
    subject: "A",
    body: "One",
  });
  const second = f.drafts.save({
    ...first,
    type: "save",
    to: "b@example.com",
    subject: "B",
  });
  assert.equal(second.customerId, "b");
  assert.equal(second.priorVersions?.[0].customerId, "a");
  assert.equal(
    f.drafts.save({ ...second, type: "save", to: "not-in-list@example.com" })
      .customerId,
    undefined,
  );
});
test("send-now validates before saving and returns the recoverable version on a later submission failure", async () => {
  const f = fixture(),
    draft = f.save();
  const action = { ...draft, type: "send-now" as const };
  await assert.rejects(
    f.drafts.sendNow({ ...action, to: "bad address" }, async () => draft),
    /有效/,
  );
  assert.equal(f.state.mailDrafts?.[0].version, 1);
  const failed = await f.drafts.sendNow(action, async () => {
    throw new Error("Wait for the sending interval");
  });
  assert.equal(failed.status, "draft");
  assert.equal(failed.version, 2);
  assert.equal(failed.approvedVersion, undefined);
  assert.match(failed.error!, /interval/);
  const retry = await f.drafts.sendNow(
    { ...failed, type: "send-now" },
    (id, v) => f.mailer.sendDraft(id, v),
  );
  assert.equal(retry.status, "sent");
  assert.equal(f.state.mailDrafts?.length, 1);
  assert.equal(f.sent.length, 1);
});
test("sent and archived messages do not consume active manual draft slots", () => {
  const f = fixture(),
    saved = f.save();
  f.state.mailDrafts = Array.from({ length: 1000 }, (_, i) => ({
    ...saved,
    id: String(i),
    status: "sent",
  }));
  const created = f.save();
  assert.equal(created.status, "draft");
  const archive = f.drafts.archive({
    type: "archive",
    id: created.id,
    version: 1,
    archive: true,
  });
  assert.ok(archive.archivedAt);
  assert.throws(() => f.drafts.approve(archive.id, 1));
  assert.equal(
    f.drafts.archive({
      type: "archive",
      id: created.id,
      version: 1,
      archive: false,
    }).archivedAt,
    undefined,
  );
});
