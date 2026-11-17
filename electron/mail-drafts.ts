import { z } from "zod";
import { personalCardImage } from "../shared/personal-card.js";
import { companyForSender, log } from "../shared/domain.js";
import type { MailDraft, MailDraftAction } from "../shared/outgoing.js";
import type { Store } from "./store.js";
import type { GmailStatus, InboxMessage } from "../shared/gmail.js";
const email = z.string().email();
export function singleReplyAddress(value: string): string {
  if (/[\r\n]/.test(value))
    throw new Error("原邮件的回复地址无效，请新建邮件并确认收件人");
  const text = value.trim();
  let address = text;
  if (text.includes("<")) {
    if (
      (text.match(/</g) || []).length !== 1 ||
      (text.match(/>/g) || []).length !== 1
    )
      throw new Error("原邮件有多个回复地址，请新建邮件并确认收件人");
    const match = text.match(/^([^<>]*)<([^<>]+)>\s*$/);
    if (!match || match[1].includes("@"))
      throw new Error("无法确定唯一回复地址，请新建邮件");
    address = match[2].trim();
  }
  if (!email.safeParse(address).success)
    throw new Error("无法确定有效的回复地址，请新建邮件并确认收件人");
  return address;
}
export function validateReadyDraft(draft: MailDraft) {
  if (!email.safeParse(draft.to).success || /[\r\n]/.test(draft.to))
    throw new Error("请填写一个有效的收件邮箱");
  if (
    !draft.subject.trim() ||
    draft.subject.length > 300 ||
    /[\r\n]/.test(draft.subject)
  )
    throw new Error("请填写有效的邮件主题");
  if (!draft.body.trim() || draft.body.length > 30000)
    throw new Error("请填写正文，最多 30000 个字符");
}
export class MailDrafts {
  constructor(
    private store: Pick<Store, "get" | "mutate">,
    private gmail: Pick<
      {
        status: () => GmailStatus;
        readMessage: (id: string) => Promise<InboxMessage>;
      },
      "status" | "readMessage"
    >,
    /** Optional body cache so replying reuses an already-loaded message. */
    private cached?: (id: string) => InboxMessage | undefined,
    /** Saved non-active senders allowed for new hand-written mail. */
    private senderAvailable?: (account: string) => boolean,
  ) {}
  private account() {
    const status = this.gmail.status();
    if (!status.connected || !status.email) throw new Error("请先连接邮箱");
    return status.email;
  }
  list() {
    const account = this.account();
    return (this.store.get().mailDrafts || [])
      .filter((d) => d.account === account)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  save(action: Extract<MailDraftAction, { type: "save" }>): MailDraft {
    // A new hand-written mail may intentionally use another saved sender.
    // Reply/forward paths still pass the currently open mailbox themselves.
    const account = action.account.trim().toLowerCase();
    if (!email.safeParse(account).success)
      throw new Error("请选择有效的发件邮箱");
    if (
      account !== this.account().toLowerCase() &&
      !this.senderAvailable?.(account)
    )
      throw new Error("邮箱已切换，请重新打开编辑器");
    let saved!: MailDraft;
    this.store.mutate((s) => {
      s.mailDrafts ||= [];
      if (action.id) {
        const row = s.mailDrafts.find(
          (d) => d.id === action.id && d.account === account,
        );
        if (!row || row.version !== action.version)
          throw new Error("草稿已变化，请重新打开最新版本");
        if (!["draft", "approved", "failed"].includes(row.status))
          throw new Error("该邮件不可再次编辑或发送");
        if (
          row.replyMessageId &&
          (action.to !== row.to || action.subject !== row.replySubject)
        )
          throw new Error("回复须保留原收件人和主题；如需更改，请新建邮件");
        Object.assign(row, {
          to: action.to,
          subject: action.subject,
          body: action.body,
          attachPersonalCard:
            action.attachPersonalCard ?? row.attachPersonalCard ?? false,
          personalCardImage:
            (action.attachPersonalCard ?? row.attachPersonalCard)
              ? personalCardImage(companyForSender(s, account))
              : undefined,
          version: row.version + 1,
          approvedVersion: undefined,
          status: "draft",
          updatedAt: new Date().toISOString(),
          error: undefined,
        });
        saved = structuredClone(row);
      } else {
        if (action.version !== undefined) throw new Error("新草稿不能指定版本");
        if (s.mailDrafts.length >= 1000)
          throw new Error("本地邮件记录已达上限，暂不能新建");
        const now = new Date().toISOString();
        saved = {
          id: crypto.randomUUID(),
          account,
          to: action.to,
          subject: action.subject,
          body: action.body,
          attachPersonalCard:
            action.attachPersonalCard ?? s.company.attachPersonalCard === true,
          personalCardImage:
            (action.attachPersonalCard ?? companyForSender(s, account).attachPersonalCard)
              ? personalCardImage(companyForSender(s, account))
              : undefined,
          version: 1,
          status: "draft",
          createdAt: now,
          updatedAt: now,
        };
        s.mailDrafts.push(saved);
      }
      log(s, "手动草稿已保存", `${saved.id} · 版本 ${saved.version}`);
    });
    return structuredClone(saved);
  }
  async forward(
    messageId: string,
    expectedAccount: string,
  ): Promise<MailDraft> {
    const account = this.account(),
      revision = this.gmail.status().connectionRevision;
    if (account !== expectedAccount)
      throw new Error("邮箱已切换，请重新打开邮件");
    const parent =
      this.cached?.(messageId) ?? (await this.gmail.readMessage(messageId));
    if (
      this.account() !== account ||
      this.gmail.status().connectionRevision !== revision
    )
      throw new Error("邮箱已切换，请重新打开邮件");
    return this.save({
      type: "save",
      account,
      to: "",
      subject: `Fwd: ${parent.subject}`.replace(/[\r\n]/g, " ").slice(0, 300),
      body: `\n\n----- 转发邮件 -----\nFrom: ${parent.from}\nDate: ${parent.date}\nSubject: ${parent.subject}\n\n${parent.body || parent.snippet}`.slice(
        0,
        30000,
      ),
    });
  }
  async reply(messageId: string, expectedAccount: string): Promise<MailDraft> {
    const status = this.gmail.status(),
      account = this.account();
    if (account !== expectedAccount)
      throw new Error("邮箱已切换，请重新选择原邮件");
    const parent =
      this.cached?.(messageId) ?? (await this.gmail.readMessage(messageId));
    if (
      this.account() !== account ||
      this.gmail.status().connectionRevision !== status.connectionRevision
    )
      throw new Error("邮箱已切换，请重新选择回复邮件");
    const to = singleReplyAddress(parent.replyTo || parent.from);
    const subject = (
      /^\s*re\s*:/i.test(parent.subject)
        ? parent.subject
        : `Re: ${parent.subject}`
    ).replace(/[\r\n]/g, " ");
    if (subject.length > 300)
      throw new Error("原邮件主题过长，请新建邮件并填写回复主题");
    let saved!: MailDraft;
    this.store.mutate((s) => {
      s.mailDrafts ||= [];
      if (s.mailDrafts.length >= 1000) throw new Error("本地邮件记录已达上限");
      const now = new Date().toISOString();
      saved = {
        id: crypto.randomUUID(),
        account,
        to,
        subject,
        body: "",
        attachPersonalCard:
          companyForSender(s, account).attachPersonalCard === true,
        personalCardImage: companyForSender(s, account).attachPersonalCard
          ? personalCardImage(companyForSender(s, account))
          : undefined,
        replyMessageId: parent.id,
        replySubject: subject,
        version: 1,
        status: "draft",
        createdAt: now,
        updatedAt: now,
      };
      s.mailDrafts.push(saved);
      log(s, "回复草稿已创建", saved.id);
    });
    return structuredClone(saved);
  }
  resolve(action: Extract<MailDraftAction, { type: "resolve" }>): MailDraft {
    const account = this.account();
    let saved!: MailDraft;
    this.store.mutate((s) => {
      const row = s.mailDrafts?.find(
        (d) => d.id === action.id && d.account === account,
      );
      if (
        !row ||
        row.version !== action.version ||
        !["uncertain", "failed"].includes(row.status)
      )
        throw new Error("邮件状态已变化，请重新打开");
      if (!action.note.trim()) throw new Error("请填写核查依据");
      (row.resolutions ??= []).push({
        outcome: action.outcome,
        note: action.note,
        at: new Date().toISOString(),
        version: row.version,
      });
      row.status = action.outcome === "sent" ? "sent" : "draft";
      row.approvedVersion = undefined;
      row.error = undefined;
      row.updatedAt = new Date().toISOString();
      if (action.outcome === "sent") row.sentAt ??= row.updatedAt;
      s.queuePaused = true;
      log(
        s,
        "手动邮件人工核查",
        `${row.id} · ${action.outcome} · ${action.note}`,
      );
      saved = structuredClone(row);
    });
    return saved;
  }
  approve(id: string, version: number): MailDraft {
    const account = this.account();
    let saved!: MailDraft;
    this.store.mutate((s) => {
      const row = s.mailDrafts?.find(
        (d) => d.id === id && d.account === account,
      );
      if (!row || row.version !== version)
        throw new Error("草稿已变化，请重新审核");
      if (!["draft", "approved"].includes(row.status))
        throw new Error("请先编辑并保存草稿，再重新审核");
      validateReadyDraft(row);
      row.approvedVersion = version;
      row.status = "approved";
      row.updatedAt = new Date().toISOString();
      saved = structuredClone(row);
      log(s, "手动草稿已批准", `${id} · 版本 ${version}`);
    });
    return saved;
  }
}
