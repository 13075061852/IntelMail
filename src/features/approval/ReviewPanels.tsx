import { FileText } from "lucide-react";
import { useEffect, useState } from "react";
import { businessCardSource } from "../../../shared/mail/business-card";
import { latest, type Company, type Customer } from "../../../shared/domain";
import {
  draftDurationLabel,
  draftTimeLabel,
} from "../../../shared/mail/draft-timing";
import { currentTranslation } from "../../../shared/mail/draft-translation";
import {
  countdownText,
  dailyProgress,
  intervalProgress,
  remainingSeconds,
  type MailQueueStatus,
} from "../../../shared/mail/queue";
import { outreachHtml } from "../../../shared/mail/outreach-html";
import { api } from "../../bridge";
import { DraftTranslationView } from "./DraftTranslation";
import { MailHtml } from "../../components/MailHtml";
import { useUnsaved } from "../../app/UnsavedChanges";
export function MailEditor({
  customer,
  company,
  senderEmail,
  save,
  busy,
  writing,
  onDirty,
}: {
  customer: Customer;
  company: Company;
  senderEmail: string;
  save: (s: string, b: string, expectedVersion: number) => Promise<boolean>;
  writing: boolean;
  busy: boolean;
  onDirty: (dirty: boolean) => void;
}) {
  const d = latest(customer);
  const [editing, setEditing] = useState(false);
  // Reviewers read the Chinese version first; the original stays one click away.
  const hasTranslation = d ? !!currentTranslation(d) : false;
  const [chinese, setChinese] = useState(hasTranslation);
  // Keep a local edit bound to the revision that the reviewer actually opened.
  const [change, setChange] = useState<{
    version: number;
    subject: string;
    body: string;
  }>();
  const subject = change?.subject ?? d?.subject ?? "";
  const body = change?.body ?? d?.body ?? "";
  const dirty = !!change;
  const conflict = !!change && change.version !== d?.version;
  const readOnly =
    writing ||
    ["queued", "sending", "sent", "uncertain"].includes(customer.status);
  useEffect(() => {
    if (dirty) return;
    setEditing(false);
    setChinese(hasTranslation);
  }, [customer.id, d?.version, hasTranslation]);
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  function update(subject: string, body: string) {
    if (!d || conflict || readOnly || busy) return;
    setChange(
      subject === d.subject && body === d.body
        ? undefined
        : { version: d.version, subject, body },
    );
  }
  function reset() {
    setChange(undefined);
    setEditing(false);
    setChinese(hasTranslation);
  }
  async function submit() {
    if (!change || conflict || readOnly || busy) return false;
    if (!(await save(subject, body, change.version))) return false;
    reset();
    return true;
  }
  useUnsaved(dirty, submit);
  if (!d)
    return (
      <div className="empty small-empty">
        <FileText size={30} />
        <p>还没有邮件草稿</p>
      </div>
    );
  return (
    <div className="mail-editor">
      <div className="recipient">
        <span>收件人</span>
        <strong>{customer.contact || customer.name}</strong>
        <span className="email-address">&lt;{customer.email}&gt;</span>
        {!readOnly && (
          <button
            type="button"
            className="text-button mail-editor-toggle"
            onClick={() => {
              setChinese(false);
              setEditing(!editing);
            }}
          >
            {editing ? "预览邮件" : "编辑邮件"}
          </button>
        )}
      </div>
      <div className="mail-editor-meta">
        版本 {d.version} · {draftTimeLabel(d.createdAt)} 生成
        {d.durationMs !== undefined &&
          ` · 用时 ${draftDurationLabel(d.durationMs)}`}
      </div>
      <div
        className="mail-language-switch"
        role="group"
        aria-label="邮件阅读语言"
      >
        <button
          type="button"
          aria-pressed={!chinese}
          onClick={() => setChinese(false)}
        >
          原文
        </button>
        <button
          type="button"
          aria-pressed={chinese}
          disabled={dirty}
          title={
            dirty
              ? "请先保存原文修改，再翻译当前版本"
              : "查看中文译文，不会发送给客户"
          }
          onClick={() => {
            setEditing(false);
            setChinese(true);
          }}
        >
          中文翻译
        </button>
      </div>
      {!chinese && (
        <div className="subject-line">
          <input
            aria-label="邮件主题"
            readOnly={readOnly || conflict || !editing || busy}
            value={subject}
            onChange={(e) => update(e.target.value, body)}
          />
        </div>
      )}
      {chinese ? (
        <DraftTranslationView
          customerId={customer.id}
          draft={d}
          company={company}
          senderEmail={senderEmail}
        />
      ) : editing ? (
        <textarea
          className="mail-body"
          aria-label="邮件正文"
          value={body}
          readOnly={readOnly || conflict || busy}
          onChange={(e) => update(subject, e.target.value)}
          spellCheck={false}
        />
      ) : (
        <div className="mail-outreach-preview">
          <MailHtml
            outgoing
            html={outreachHtml(
              body,
              company,
              businessCardSource(company, senderEmail),
            )}
          />
        </div>
      )}
      {d.feedback && customer.status === "rejected" && (
        <div className="feedback">
          <strong>重写意见</strong>
          <p>{d.feedback}</p>
        </div>
      )}
      {dirty && (
        <div className="save-bar">
          {conflict ? (
            <>
              <span role="alert">
                已产生新版，保留了你的修改。请先复制需要的内容。
              </span>
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => {
                  if (window.confirm("放弃本地修改并载入最新版本？")) reset();
                }}
              >
                载入最新版本
              </button>
            </>
          ) : (
            <>
              <span>
                {writing ? "正在写信，暂时无法保存" : "修改后需重新审批"}
              </span>
              <button
                type="button"
                className="button primary"
                disabled={busy || readOnly}
                onClick={() => void submit()}
              >
                保存修改
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
export function QueueSummary({ paused }: { paused: boolean }) {
  const [status, setStatus] = useState<MailQueueStatus>();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let alive = true;
    const load = () =>
      void api
        .getMailQueue()
        .then((next) => {
          if (alive) setStatus(next);
        })
        .catch(() => undefined);
    load();
    const timer = setInterval(load, 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  // The countdown ticks locally so it stays smooth between polls.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  const queued = status?.queued ?? 0,
    readyQueued = status?.readyQueued ?? queued,
    isPaused = paused || status?.paused,
    sent = status?.dailySent ?? 0,
    limit = status?.dailyLimit ?? 0,
    left = status ? remainingSeconds(status, now) : 0,
    phase = !status
      ? "loading"
      : status.sending
        ? "sending"
        : isPaused
          ? "paused"
          : queued === 0
            ? "idle"
            : readyQueued === 0
              ? "blocked"
              : left > 0
                ? "waiting"
                : "ready",
    progress = status ? dailyProgress(status) : 0;
  return (
    <div
      className={`queue-summary is-${phase}${phase === "waiting" && left <= 5 ? " is-soon" : ""}`}
    >
      <div className="queue-daily">
        <span className="queue-daily-label">今日已发送</span>
        <strong className="queue-daily-count">
          {sent}
          <small>/{limit}</small>
        </strong>
        <div
          className="queue-meter"
          role="progressbar"
          aria-label="今日发送额度"
          aria-valuemin={0}
          aria-valuemax={limit}
          aria-valuenow={sent}
        >
          <i style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
      </div>
      {phase === "paused" && (
        <span className="queue-chip">已暂停 · 待发 {queued} 封</span>
      )}
      {phase !== "paused" && (
        <div className="queue-next">
          <span className="queue-pulse" aria-hidden="true" />
          <span className="queue-next-label">
            {phase === "loading"
              ? "读取队列状态…"
              : phase === "sending"
                ? "正在发送邮件…"
                : phase === "idle"
                  ? "暂无排队邮件"
                  : phase === "blocked"
                    ? "等待发件账号恢复"
                    : phase === "ready"
                      ? "即将发送下一封"
                      : "下一封邮件"}
          </span>
          {phase === "waiting" && status?.nextAt && left >= 3600 ? (
            <time dateTime={new Date(status.nextAt).toISOString()}>
              {new Date(status.nextAt).toLocaleString("zh-CN", {
                month: "numeric",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
              })}{" "}
              起
            </time>
          ) : (
            phase === "waiting" && (
              <strong className="queue-countdown" role="timer">
                {countdownText(left)}
              </strong>
            )
          )}
          {queued > 0 && <span className="queue-chip">排队 {queued} 封</span>}
          {!!status?.retryQueued && (
            <span className="queue-chip">待补发 {status.retryQueued} 封</span>
          )}
          {queued > readyQueued && (
            <span className="queue-chip">
              账号暂停或不可用 {queued - readyQueued} 封
            </span>
          )}
          {(phase === "waiting" || phase === "ready") && status && (
            <span className="queue-timer" aria-hidden="true">
              <i
                style={{
                  transform: `scaleX(${intervalProgress(status, now)})`,
                }}
              />
            </span>
          )}
        </div>
      )}
    </div>
  );
}
