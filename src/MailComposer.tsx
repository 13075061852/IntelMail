import { navigateSafely, useUnsaved } from "./UnsavedChanges";
import { useEffect, useRef, useState } from "react";
import {
  Send,
  Save,
  Reply,
  Loader2,
  FileText,
  CheckCircle2,
  MessageSquare,
} from "lucide-react";
import { Dialog } from "./Dialog";
import { Select } from "./Select";
import { contentLanguage, contentLanguageOptions } from "../shared/content-languages";
import { api } from "./bridge";
import type { Company, SenderAccount } from "../shared/domain";
import type { MailDraft } from "../shared/outgoing";
import { personalCardHtml } from "../shared/personal-card";
import type { WebsiteReplyRequest } from "../shared/website-reply-assistant";
import { WebsiteReplyAssistant } from "./WebsiteReplyAssistant";
import "./mail-composer.css";
const friendly = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    "",
  );
export const draftStatus: Record<MailDraft["status"], string> = {
  draft: "草稿",
  approved: "已审核",
  sending: "正在发送",
  sent: "已发送",
  failed: "发送失败",
  uncertain: "待核查",
};
export function MailComposer({
  account,
  initial,
  websiteReply,
  timelineContext,
  close,
}: {
  account: string;
  initial?: MailDraft;
  timelineContext?: { research?: string; title: string; subject?: string; body?: string; at?: string; template?: string };
  websiteReply?: {
    to: string;
    subject: string;
    customer: WebsiteReplyRequest["customer"];
    messageTranslation?: string;
    receivedAt?: string;
    onSent: () => void;
  };
  close: () => void;
}) {
  const isWebsiteReply = !!websiteReply;
  const [showInquiryTranslation, setShowInquiryTranslation] = useState(false);
  const [draftLanguage, setDraftLanguage] = useState("");
  const [resolveOpen, setResolveOpen] = useState(false);
  const [senderAccounts, setSenderAccounts] = useState<SenderAccount[]>([]);
  const [selectedAccount, setSelectedAccount] = useState(
    initial?.account || account,
  );
  const [attachPersonalCard, setAttachPersonalCard] = useState(
    initial?.attachPersonalCard === true,
  );
  const [personalImage, setPersonalImage] = useState(
    initial?.personalCardImage,
  );
  const [defaultPersonalCard, setDefaultPersonalCard] = useState(false);
  const [personalCompany, setPersonalCompany] = useState<Company>();
  const [defaultReplyModel, setDefaultReplyModel] = useState<WebsiteReplyRequest["modelSelection"]>();
  const personalChoice = useRef(false);
  useEffect(() => {
    let live = true;
    void api.getSenderAccounts().then((accounts) => {
      if (!live) return;
      setSenderAccounts(accounts);
      if (!initial && accounts.length && !accounts.some((item) => item.email === selectedAccount))
        setSelectedAccount(accounts[0].email);
    }).catch(() => {});
    void api
      .getState()
      .then((state) => {
        if (!live) return;
        if (isWebsiteReply) {
          const { provider, model, baseUrl } = state.settings;
          setDefaultReplyModel(provider !== "custom" || baseUrl ? { provider, model } : undefined);
        }
        const company =
          state.companyProfiles?.[selectedAccount.toLowerCase()] ?? state.company;
        setPersonalImage(initial?.personalCardImage || company.personalCardImage);
        setPersonalCompany(company);
        if (!initial && !personalChoice.current) {
          setAttachPersonalCard(company.attachPersonalCard === true);
          setDefaultPersonalCard(company.attachPersonalCard === true);
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [initial, selectedAccount, isWebsiteReply]);
  const [draft, setDraft] = useState(initial),
    [to, setTo] = useState(initial?.to ?? websiteReply?.to ?? ""),
    [subject, setSubject] = useState(initial?.subject ?? websiteReply?.subject ?? ""),
    [body, setBody] = useState(initial?.body || "");
  const [stage, setStage] = useState<"edit" | "result">(
      initial && ["sent", "uncertain", "sending"].includes(initial.status)
        ? "result"
        : "edit",
    ),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [savedNotice, setSavedNotice] = useState("");
  const busyRef = useRef(false),
    live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const dirty =
    to !== (draft?.to ?? websiteReply?.to ?? "") ||
    subject !== (draft?.subject ?? websiteReply?.subject ?? "") ||
    body !== (draft?.body || "") ||
    attachPersonalCard !==
      (draft ? draft.attachPersonalCard === true : defaultPersonalCard) ||
    selectedAccount !== (draft?.account || account);
  const locked =
    !!draft && ["sending", "sent", "uncertain"].includes(draft.status);
  const dismiss = () => {
    if (busyRef.current) return;
    navigateSafely(close);
  };
  async function persist() {
    if (draft && !dirty && draft.status !== "failed") return draft;
    const value = await api.mailDraftAction({
      type: "save",
      attachPersonalCard,
      account: selectedAccount,
      ...(draft ? { id: draft.id, version: draft.version } : {}),
      to,
      subject,
      body,
    });
    if (live.current) {
      setDraft(value);
      setSavedNotice("草稿已保存到本机");
    }
    return value;
  }
  useUnsaved(dirty && !locked, async () => {
    try {
      await persist();
      return true;
    } catch (e) {
      setError(friendly(e));
      return false;
    }
  });
  async function sendNow() {
    if (busyRef.current || locked) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    setSavedNotice("");
    try {
      if (!to.trim() || !subject.trim() || !body.trim())
        throw new Error("请填写收件人、主题和正文后再发送");
      // Hand-written mail goes out at once; only AI drafts queue for approval.
      const sent = await api.mailDraftAction({
        type: "send-now",
        attachPersonalCard,
        account: selectedAccount,
        ...(draft ? { id: draft.id, version: draft.version } : {}),
        to,
        subject,
        body,
      });
      if (live.current) {
        setDraft(sent);
        setStage("result");
        if (sent.status === "sent") websiteReply?.onSent();
      }
    } catch (e) {
      if (live.current) setError(friendly(e));
    } finally {
      busyRef.current = false;
      if (live.current) setBusy(false);
    }
  }
  async function translateDraftText() {
    if (!draftLanguage || !body.trim() || busyRef.current || locked) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    setSavedNotice("正在翻译草稿…");
    try {
      const result = await api.translateReply(subject, body, contentLanguage.parse(draftLanguage));
      if (result.subject.length > 300 || result.body.length > 30000)
        throw new Error("译文超过邮件长度限制。");
      if (!live.current) return;
      setSubject(result.subject);
      setBody(result.body);
      setSavedNotice("已翻译草稿");
    } catch (e) {
      if (live.current) {
        setSavedNotice("");
        setError(friendly(e));
      }
    } finally {
      busyRef.current = false;
      if (live.current) setBusy(false);
    }
  }
  const cardPreview = attachPersonalCard && (
    <div
      className="personal-card-preview"
      dangerouslySetInnerHTML={{
        __html: personalCardHtml({
          ...personalCompany,
          personalCardImage: personalImage,
        }),
      }}
    />
  );
  return (
    <Dialog
      title={
        stage === "result"
          ? "发送记录"
          : websiteReply
            ? "回复网站留言"
            : draft?.replyMessageId
              ? "回复邮件"
              : "写邮件"
      }
      close={dismiss}
      protectChanges={false}
      className={`mail-compose-dialog${websiteReply && stage === "edit" ? " has-reply-assistant" : ""}`}
    >
      {timelineContext && stage === "edit" && <details className="website-reply-inquiry">
        <summary>{timelineContext.title}</summary>
        {timelineContext.at && <p>{new Date(timelineContext.at).toLocaleString()}</p>}
        {timelineContext.subject && <strong>{timelineContext.subject}</strong>}
        {timelineContext.template && <p>原模板 · {timelineContext.template}</p>}
        {timelineContext.body && <div className="website-reply-inquiry-message">{timelineContext.body}</div>}
        {timelineContext.research && <details><summary>已有客户研究</summary><div className="website-reply-inquiry-message">{timelineContext.research}</div></details>}
      </details>}
      {websiteReply && stage === "edit" && (
        <section className="website-reply-inquiry" aria-label="客户留言">
          <div className="website-reply-inquiry-heading">
            <h3><MessageSquare size={16} aria-hidden="true" /> 客户留言</h3>
            {websiteReply.messageTranslation && (
              <button
                type="button"
                className="text-button"
                onClick={() => setShowInquiryTranslation((show) => !show)}
              >
                {showInquiryTranslation ? "查看留言原文" : "查看留言译文"}
              </button>
            )}
          </div>
          <div className="website-reply-inquiry-meta">
            <strong>{websiteReply.customer.name || websiteReply.to}</strong>
            {websiteReply.customer.company && <span>{websiteReply.customer.company}</span>}
            {websiteReply.receivedAt && <span>{websiteReply.receivedAt}</span>}
          </div>
          <div
            className="website-reply-inquiry-message"
            tabIndex={0}
            aria-label={showInquiryTranslation ? "留言译文" : "留言原文"}
            lang={showInquiryTranslation ? "zh-CN" : websiteReply.customer.locale}
            key={showInquiryTranslation ? "translation" : "original"}
          >
            {showInquiryTranslation ? websiteReply.messageTranslation : websiteReply.customer.message}
          </div>
        </section>
      )}
      <div className="mail-compose-content">
        {error && (
          <div className="mail-compose-error" role="alert">
            {error}
          </div>
        )}
        {stage === "edit" ? (
          <>
            {websiteReply && <h3 className="website-reply-editor-heading">撰写回复</h3>}
            <div className="mail-compose-field">
              <span>发件人</span>
              {initial?.replyMessageId ? (
                <strong>{selectedAccount}</strong>
              ) : senderAccounts.length ? (
                <Select
                  ariaLabel="发件账号"
                  value={selectedAccount}
                  disabled={busy || locked}
                  onChange={setSelectedAccount}
                  options={senderAccounts.map((item) => ({
                    value: item.email,
                    label: item.label,
                  }))}
                />
              ) : (
                <strong>{selectedAccount}</strong>
              )}
            </div>
            <label className="mail-compose-field">
              <span>收件人</span>
              <input
                aria-label="收件邮箱"
                disabled={busy}
                inputMode="email"
                autoComplete="off"
                value={to}
                readOnly={!!(draft?.replyMessageId || draft?.followUpSendId || websiteReply)}
                onChange={(e) => {
                  setTo(e.target.value);
                  setSavedNotice("");
                }}
                placeholder="recipient@example.com"
              />
            </label>
            <label className="mail-compose-field">
              <span>主题</span>
              <input
                aria-label="邮件主题（手动）"
                disabled={busy}
                maxLength={300}
                value={subject}
                readOnly={!!draft?.replyMessageId}
                onChange={(e) => {
                  setSubject(e.target.value);
                  setSavedNotice("");
                }}
                placeholder="填写邮件主题"
              />
            </label>
            {draft?.replyMessageId && (
              <p className="mail-compose-reply-note">
                <Reply size={13} />
                回复将归入原邮件会话。
              </p>
            )}
            <label className="mail-compose-body">
              <span>正文</span>
              <textarea
                aria-label="邮件正文（手动）"
                disabled={busy}
                maxLength={30000}
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                  setSavedNotice("");
                }}
                placeholder={
                  draft?.replyMessageId
                    ? "填写本次回复内容，无需重复粘贴原信"
                    : "在这里编写邮件内容…"
                }
              />
            </label>
            {!websiteReply && <div className="mail-compose-translation">
              <Select ariaLabel="草稿翻译语言" options={[{ value: "", label: "选择翻译语言" }, ...contentLanguageOptions]}
                value={draftLanguage} onChange={setDraftLanguage} disabled={busy} menuMinWidth={144} />
              <button type="button" className="button" disabled={busy || !draftLanguage || !body.trim()}
                onClick={() => void translateDraftText()}>翻译草稿</button>
            </div>}
            {websiteReply && cardPreview && (
              <details className="website-reply-card-details">
                <summary>预览个人名片</summary>
                {cardPreview}
              </details>
            )}
            <div className="mail-compose-bottom">
              <label className="card-attach-toggle">
                <input
                  type="checkbox"
                  checked={attachPersonalCard}
                  disabled={busy}
                  onChange={(e) => {
                    personalChoice.current = true;
                    setAttachPersonalCard(e.target.checked);
                    setSavedNotice("");
                  }}
                />
                附带个人名片
              </label>
              <span role="status">
                {savedNotice || `${body.length} / 30000 字符`}
              </span>
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() =>
                  void persist().catch((e) => setError(friendly(e)))
                }
              >
                <Save size={14} />
                保存草稿
              </button>
              <button
                type="button"
                className="button primary"
                disabled={busy}
                onClick={() => void sendNow()}
              >
                {busy ? (
                  <Loader2 size={14} className="spin" />
                ) : (
                  <Send size={14} />
                )}
                发送
              </button>
            </div>
            {!websiteReply && cardPreview}
          </>
        ) : (
          <>
            {stage === "result" && (
              <div
                className={`mail-compose-result ${draft?.status || ""}`}
                role="status"
              >
                {draft?.status === "sent" ? (
                  <CheckCircle2 size={19} />
                ) : (
                  <FileText size={19} />
                )}
                <div>
                  <strong>{draft ? draftStatus[draft.status] : ""}</strong>
                  <p>
                    {draft?.status === "sent"
                      ? "邮件已发送"
                      : draft?.error || "请等待发送结果。"}
                  </p>
                </div>
              </div>
            )}
            <dl className="mail-review-meta">
              <div>
                <dt>发件人</dt>
                <dd>{draft?.account}</dd>
              </div>
              <div>
                <dt>收件人</dt>
                <dd>{draft?.to}</dd>
              </div>
              <div>
                <dt>主题</dt>
                <dd>{draft?.subject}</dd>
              </div>
              {draft?.replyMessageId && (
                <div>
                  <dt>回复方式</dt>
                  <dd>回复原邮件，Gmail 自动引用原信。</dd>
                </div>
              )}
            </dl>
            {draft && ["failed", "uncertain"].includes(draft.status) && (
              <button className="button" onClick={() => setResolveOpen(true)}>
                核查发送结果
              </button>
            )}
            {resolveOpen && draft && (
              <Dialog
                title="核查发送结果"
                close={() => {
                  if (!busy) setResolveOpen(false);
                }}
              >
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const d = new FormData(e.currentTarget);
                    setBusy(true);
                    try {
                      const result = await api.mailDraftAction({
                        type: "resolve",
                        id: draft.id,
                        version: draft.version,
                        outcome: String(d.get("outcome")) as
                          "sent" | "not-sent",
                        note: String(d.get("note")),
                      });
                      setDraft(result);
                      setResolveOpen(false);
                      setStage(result.status === "draft" ? "edit" : "result");
                      if (result.status === "sent") websiteReply?.onSent();
                    } catch (e) {
                      setError(friendly(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <label>
                    核查结果
                    <select name="outcome">
                      <option value="sent">已确认发送</option>
                      <option value="not-sent">已确认未发送，返回草稿</option>
                    </select>
                  </label>
                  <label>
                    核查依据
                    <textarea name="note" required maxLength={2000} />
                  </label>
                  <div className="dialog-footer">
                    <button className="button primary" disabled={busy}>
                      保存结果
                    </button>
                  </div>
                </form>
              </Dialog>
            )}
            <pre className="mail-review-body">{draft?.body}</pre>
            <div className="mail-compose-bottom">
              <span>
                {draft?.sentAt
                  ? new Date(draft.sentAt).toLocaleString("zh-CN")
                  : ""}
              </span>
              {draft?.status === "failed" && (
                <button className="button" onClick={() => setStage("edit")}>
                  编辑后重新发送
                </button>
              )}
              <button className="button" onClick={close}>
                关闭记录
              </button>
            </div>
          </>
        )}
      </div>
      {websiteReply && (
        <div className="mail-compose-assistant" hidden={stage !== "edit"}>
          <WebsiteReplyAssistant
            customer={websiteReply.customer}
            sender={selectedAccount}
            company={personalCompany}
            attachPersonalCard={attachPersonalCard}
            personalImage={personalImage}
            defaultModel={defaultReplyModel}
            draft={{ subject, body }}
            disabled={busy || stage !== "edit"}
            onApply={(suggestion) => {
              setSubject(suggestion.subject);
              setBody(suggestion.body);
              setSavedNotice("");
            }}
          />
        </div>
      )}
    </Dialog>
  );
}
export function MailDraftsDialog({
  openDraft,
  close,
}: {
  openDraft: (draft: MailDraft) => void;
  close: () => void;
}) {
  const [rows, setRows] = useState<MailDraft[]>([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    const reload = () => {
      void api
        .getMailDrafts()
        .then((value) => {
          if (live) {
            setRows(value);
            setError("");
          }
        })
        .catch((e) => {
          if (live) setError(friendly(e));
        })
        .finally(() => {
          if (live) setLoading(false);
        });
    };
    reload();
    const off = api.onChange(reload);
    return () => {
      live = false;
      off();
    };
  }, []);
  return (
    <Dialog title="草稿与发件记录" close={close} className="mail-drafts-dialog">
      <div className="mail-drafts-content">
        <p className="mail-compose-note">仅本机记录，非 Gmail 云端草稿。</p>
        {error && (
          <div role="alert" className="mail-compose-error">
            {error}
          </div>
        )}
        {rows.length ? (
          rows.map((row) => (
            <button
              className="mail-draft-row"
              key={row.id}
              onClick={() => openDraft(row)}
            >
              <FileText size={16} />
              <span>
                <strong>{row.subject || "（无主题草稿）"}</strong>
                <small>{row.to || "尚未填写收件人"}</small>
              </span>
              <em className={`mail-draft-status ${row.status}`}>
                {draftStatus[row.status]}
              </em>
              <time>{new Date(row.updatedAt).toLocaleDateString("zh-CN")}</time>
            </button>
          ))
        ) : (
          <div className="empty">
            <FileText size={28} />
            <p>{loading ? "正在加载…" : "还没有本机草稿或发件记录"}</p>
          </div>
        )}
      </div>
    </Dialog>
  );
}
