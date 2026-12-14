import { useState } from "react";
import type { AppState, Command, Customer } from "../../../shared/domain";
import { pendingOutreach } from "../../../shared/mail/resolution";
import { Dialog } from "../../components/Dialog";
import { Select } from "../../components/Select";
export function CustomerWorkflowPanel({
  customer,
  state,
  command,
}: {
  customer: Customer;
  state: AppState;
  command: (c: Command) => Promise<boolean>;
}) {
  const [resolve, setResolve] = useState<{
    customerId: string;
    attemptId: string | null;
  }>();
  const attempt = pendingOutreach(state, customer);
  const changed =
    !!resolve &&
    (resolve.customerId !== customer.id ||
      resolve.attemptId !== (attempt?.id ?? null));
  const [busy, setBusy] = useState(false);
  const records = (state.sendRecords ?? []).filter(
    (r) => r.customerId === customer.id,
  );
  async function save(c: Command, close: () => void) {
    setBusy(true);
    try {
      if (await command(c)) close();
    } finally {
      setBusy(false);
    }
  }
  if (
    !records.length &&
    !["uncertain", "failed"].includes(customer.status) &&
    !(customer.status === "sent" && !customer.blocked)
  )
    return null;
  return (
    <section className="workflow-panel">
      <div className="action-row">
        {customer.status === "sent" && !customer.blocked && (
          <button
            className="button"
            disabled={busy}
            onClick={() =>
              void save({ type: "follow-up", id: customer.id }, () => {})
            }
          >
            创建下一轮跟进
          </button>
        )}
        {["uncertain", "failed"].includes(customer.status) && (
          <button
            className="button"
            onClick={() =>
              setResolve({
                customerId: customer.id,
                attemptId: attempt?.id ?? null,
              })
            }
          >
            核查发送结果
          </button>
        )}
      </div>
      {!!records.length && (
        <details>
          <summary>发送记录 · {records.length}</summary>
          {[...records].reverse().map((r) => (
            <article className="send-record" key={r.id}>
              <strong>{r.subject}</strong>
              {r.legacy && (
                <span
                  className="tag"
                  title="来自旧版保存的数据，原始发送快照未记录"
                >
                  旧版记录
                </span>
              )}
              <div>
                {r.from} → {r.to}
              </div>
              <small>
                {r.submittedAt
                  ? new Date(r.submittedAt).toLocaleString()
                  : "时间未记录"}{" "}
                ·{" "}
                {
                  {
                    sending: "发送中",
                    sent: "已发送",
                    failed: "失败",
                    uncertain: "待核查",
                  }[r.status]
                }
              </small>
              <details>
                <summary>
                  {r.legacy ? "查看旧版保存内容" : "查看当时内容"}
                </summary>
                <pre>{r.body}</pre>
                <small>{r.providerMessageId || r.id}</small>
              </details>
              {r.resolution && <p>核查：{r.resolution.note}</p>}
            </article>
          ))}
        </details>
      )}
      {resolve && (
        <Dialog
          title="核查发送结果"
          close={() => {
            if (!busy) setResolve(undefined);
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (changed || busy) return;
              const d = new FormData(e.currentTarget);
              void save(
                {
                  type: "resolve-send",
                  id: resolve.customerId,
                  attemptId: resolve.attemptId,
                  outcome: String(d.get("outcome")) as "sent" | "not-sent",
                  note: String(d.get("note")),
                },
                () => setResolve(undefined),
              );
            }}
          >
            {changed ? (
              <p role="alert" className="warning">
                发送记录已更新，请关闭后重新核查。
              </p>
            ) : attempt ? (
              <p className="confirm-copy">
                {attempt.subject} · 第 {attempt.version} 版<br />
                {attempt.from} → {attempt.to}
                <br />
                {attempt.submittedAt} · {attempt.id}
              </p>
            ) : (
              <p className="confirm-copy">
                没有待核查的提交记录。本次只更新客户状态。
              </p>
            )}
            <label>
              核查结果
              <Select
                name="outcome"
                options={[
                  { value: "sent", label: "已在服务商确认发送" },
                  { value: "not-sent", label: "已确认未发送，返回审批" },
                ]}
              />
            </label>
            <label>
              核查依据
              <textarea name="note" required maxLength={2000} />
            </label>
            <div className="dialog-footer">
              <button className="button primary" disabled={busy || changed}>
                记录结果
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </section>
  );
}
