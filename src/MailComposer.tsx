import { navigateSafely, useUnsaved } from "./UnsavedChanges";
import { useEffect, useRef, useState } from "react";
import {
  Send,
  Save,
  Reply,
  Loader2,
  FileText,
  CheckCircle2,
} from "lucide-react";
import { Dialog } from "./Dialog";
import { Select } from "./Select";
import { api } from "./bridge";
import type { Company, SenderAccount } from "../shared/domain";
import type { MailDraft } from "../shared/outgoing";
import { personalCardHtml } from "../shared/personal-card";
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
  close,
}: {
  account: string;
  initial?: MailDraft;
  close: () => void;
}) {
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
  }, [initial, selectedAccount]);
  const [draft, setDraft] = useState(initial),
    [to, setTo] = useState(initial?.to || ""),
    [subject, setSubject] = useState(initial?.subject || ""),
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
    to !== (draft?.to || "") ||
    subject !== (draft?.subject || "") ||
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
      }
    } catch (e) {
      if (live.current) setError(friendly(e));
    } finally {
      busyRef.current = false;
      if (live.current) setBusy(false);
    }
  }
  return (
    <Dialog
      title={
        stage === "result"
          ? "发送记录"
          : draft?.replyMessageId
            ? "回复邮件"
            : "写邮件"
      }
      close={dismiss}
      protectChanges={false}
      className="mail-compose-dialog"
    >
      <div className="mail-compose-content">
        {error && (
          <div className="mail-compose-error" role="alert">
            {error}
          </div>
        )}
        {stage === "edit" ? (
          <>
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
                readOnly={!!draft?.replyMessageId}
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
            {attachPersonalCard && (
              <div
                className="personal-card-preview"
                dangerouslySetInnerHTML={{
                  __html: personalCardHtml({
                    ...personalCompany,
                    personalCardImage: personalImage,
                  }),
                }}
              />
            )}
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
