import { Check, Send } from "lucide-react";
import { lazy, Suspense, useMemo, useState } from "react";
import {
  companyForSender,
  latest,
  type AppState,
  type SenderAccount,
} from "../../../shared/domain";
import {
  captureReview,
  reviewedBody,
  senderChanged,
  validRecipient,
  validateReview,
  type DeliveryCommand,
} from "../../../shared/mail/approval";
import { isMailQueuePaused } from "../../../shared/mail/queue";
import { Select } from "../../components/Select";
import "./approval.css";

const ApprovalPreview = lazy(() => import("./ApprovalPreview"));

type Props = {
  state: AppState;
  mode: "approve" | "send";
  ids: string[];
  senders: SenderAccount[];
  preferredSender: string;
  writing: ReadonlySet<string>;
  busy: boolean;
  error: string;
  submit: (value: DeliveryCommand) => Promise<boolean>;
  rememberSender: (id: string) => void;
  close: () => void;
};

export function ApprovalPanel({
  state,
  mode,
  ids,
  senders,
  preferredSender,
  writing,
  busy,
  error,
  submit,
  rememberSender,
  close,
}: Props) {
  // Capture on mount, not on confirm or after the lazy-loaded preview arrives.
  const [batch] = useState(() => {
    const byId = new Map(state.customers.map((c) => [c.id, c]));
    return {
      customers: ids.map((id) => byId.get(id)).filter((c) => c !== undefined),
      ids: [...ids],
      state,
      senders,
    };
  });
  const [index, setIndex] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const [senderId, setSenderId] = useState(() => {
    const bound =
      mode === "send" ? batch.customers[0]?.senderAccountId : undefined;
    return (
      batch.senders.find((s) => s.id === bound)?.id ||
      batch.senders.find((s) => s.id === preferredSender)?.id ||
      batch.senders[0]?.id ||
      ""
    );
  });
  const sender = batch.senders.find((s) => s.id === senderId);
  const company = companyForSender(batch.state, sender?.email);
  const customer = batch.customers[index];
  const draft = customer && latest(customer);
  const review = useMemo(() => {
    if (
      !batch.ids.length ||
      batch.customers.length !== batch.ids.length ||
      batch.customers.some((c) => !latest(c))
    )
      return { reason: "客户或草稿已变化，请关闭窗口后重新预览。" };
    const missing = batch.customers.filter((c) => !validRecipient(c.email));
    if (missing.length)
      return {
        reason: missing.length + " 位客户缺少有效邮箱，请补充后再审批。",
      };
    if (!sender)
      return { reason: "没有可用发件账号，请先在设置中完成邮箱配置。" };
    const live = senders.find((s) => s.id === sender.id);
    if (!live) return { reason: "发件账号已变化，请重新预览。" };
    try {
      const changed = batch.customers.some((c) =>
        senderChanged(c, latest(c)!, sender.id, company),
      );
      const command: DeliveryCommand = {
        type: mode === "approve" || changed ? "approve" : "queue",
        ids: batch.ids,
        senderAccountId: sender.id,
        review: captureReview(batch.customers, sender, company, changed),
      };
      validateReview(
        state,
        command,
        live,
        companyForSender(state, live.email),
        (id) => writing.has(id),
      );
      return { command, changed };
    } catch (e) {
      return {
        reason: e instanceof Error ? e.message : "审批内容已变化，请重新预览。",
      };
    }
  }, [batch, sender, senders, company, state, mode, writing]);

  async function confirm() {
    if (!review.command || busy || (review.changed && !confirmed)) return;
    if (await submit(review.command)) {
      rememberSender(senderId);
      close();
    }
  }

  return (
    <div className="approval-content">
      <div className="approval-top">
        <strong>{batch.ids.length} 封邮件</strong>
        <span>
          {isMailQueuePaused(state)
            ? "队列已暂停"
            : `间隔 ${state.settings.intervalSeconds} 秒 · 每日最多 ${state.settings.dailyLimit} 封`}
        </span>
      </div>
      {!!batch.senders.length && (
        <label className="send-account-select">
          发件账号
          <Select
            ariaLabel="队列发件账号"
            value={senderId}
            disabled={busy}
            onChange={(id) => {
              setSenderId(id);
              setConfirmed(false);
            }}
            options={batch.senders.map((account) => ({
              value: account.id,
              label: account.label,
            }))}
          />
        </label>
      )}
      {customer && draft && (
        <section className="approval-preview" aria-label="最终发信预览">
          <div className="approval-top">
            <span>
              {customer.email || "缺少邮箱"} · 版本 {draft.version}
            </span>
            {batch.ids.length > 1 && (
              <div className="action-row">
                <button
                  type="button"
                  className="button"
                  disabled={index === 0}
                  onClick={() => setIndex(index - 1)}
                >
                  上一封
                </button>
                {index + 1} / {batch.ids.length}
                <button
                  type="button"
                  className="button"
                  disabled={index + 1 === batch.ids.length}
                  onClick={() => setIndex(index + 1)}
                >
                  下一封
                </button>
              </div>
            )}
          </div>
          <strong>{draft.subject}</strong>
          <div className="approval-body">
            <Suspense fallback={<span role="status">正在加载最终预览…</span>}>
              <ApprovalPreview
                company={company}
                body={reviewedBody(draft, company)}
                email={sender?.email}
              />
            </Suspense>
          </div>
        </section>
      )}
      {review.changed && (
        <label className="approval-confirm">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          <span>
            客户或发件身份已变化。我已核对本批邮件正文、签名和名片，确认重新审批。
          </span>
        </label>
      )}
      {(review.reason || error) && (
        <p role="alert" className="warning">
          {review.reason || error}
        </p>
      )}
      <div className="dialog-footer">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={close}
        >
          取消
        </button>
        <button
          type="button"
          className="button primary"
          disabled={busy || !review.command || (review.changed && !confirmed)}
          onClick={() => void confirm()}
        >
          {mode === "approve" ? <Check size={15} /> : <Send size={15} />}
          {review.changed
            ? "重新批准并排队"
            : mode === "approve"
              ? "批准并排队"
              : "确认加入"}
        </button>
      </div>
    </div>
  );
}
