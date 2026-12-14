import { useState } from "react";
import { Mail } from "lucide-react";
import type { SenderAccount } from "../../../shared/domain";
import type { SubscriptionThanksConfig } from "../../../shared/website/subscription-thanks";
import { api } from "../../bridge";
import { Dialog } from "../../components/Dialog";
import { Select } from "../../components/Select";

export function SubscriptionThanksDialog({
  config,
  senders,
  close,
}: {
  config: SubscriptionThanksConfig;
  senders: SenderAccount[];
  close: () => void;
}) {
  const [form, setForm] = useState(config);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const senderAvailable = senders.some((sender) => sender.id === form.senderId);
  return (
    <Dialog
      title="自动发送订阅感谢信"
      close={() => {
        if (!busy) close();
      }}
      className="subscription-thanks-dialog"
    >
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          setBusy(true);
          setError("");
          try {
            await api.saveSubscriptionThanks(form);
            close();
          } catch (cause) {
            setError(
              (cause instanceof Error ? cause.message : String(cause)).replace(
                /^Error invoking remote method '[^']+': (?:Error: )?/,
                "",
              ),
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={form.enabled}
            disabled={busy}
            onChange={(event) =>
              setForm({ ...form, enabled: event.target.checked })
            }
          />
          新订阅自动发送感谢信
        </label>
        <p className="website-inquiry-hint">
          IntelMail 运行且网站后台已连接时，每 15
          秒检查新订阅。启用前的订阅会跳过。
        </p>
        <div className="subscription-thanks-sender">
          <span>发件邮箱</span>
          <Select
            ariaLabel="感谢信发件邮箱"
            disabled={busy || senders.length === 0}
            value={senderAvailable ? form.senderId : ""}
            options={[
              {
                value: "",
                label: senders.length ? "选择发件邮箱" : "暂无可用发件邮箱",
                disabled: true,
              },
              ...senders.map((sender) => ({
                value: sender.id,
                label: sender.label,
              })),
            ]}
            onChange={(senderId) => setForm({ ...form, senderId })}
          />
        </div>
        <label>
          感谢信主题
          <input
            value={form.subject}
            maxLength={300}
            required={form.enabled}
            disabled={busy}
            onChange={(event) =>
              setForm({ ...form, subject: event.target.value })
            }
          />
        </label>
        <label>
          感谢信正文
          <textarea
            value={form.body}
            rows={7}
            maxLength={30000}
            required={form.enabled}
            disabled={busy}
            onChange={(event) => setForm({ ...form, body: event.target.value })}
          />
        </label>
        {error && (
          <p className="website-inquiries-error" role="alert">
            {error}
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
            type="submit"
            className="button primary"
            disabled={busy || (form.enabled && !senderAvailable)}
          >
            <Mail size={15} aria-hidden="true" />{" "}
            {busy ? "正在保存…" : "保存设置"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
