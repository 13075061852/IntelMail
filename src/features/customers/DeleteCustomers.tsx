import { useMemo, useState } from "react";
import { Dialog } from "../../components/Dialog";
import type { Customer, Command } from "../../../shared/domain";
import {
  customerRevision,
  deletionRequest,
} from "../../../shared/customers/review";

type Selection = { mode: "draft-delete" | "customer-delete"; ids: string[] };
export function DeleteCustomers({
  selection,
  customers,
  busy,
  command,
  onDone,
  close,
}: {
  selection: Selection;
  customers: Customer[];
  busy: boolean;
  command: (command: Command, message: string) => Promise<boolean>;
  onDone: (ids: Set<string>) => void;
  close: () => void;
}) {
  const { ids, mode } = selection;
  const drafts = mode === "draft-delete";
  const current = useMemo(() => {
    const wanted = new Set(ids);
    return customers.filter((c) => wanted.has(c.id));
  }, [customers, ids]);
  const [targets] = useState(current);
  const many = targets.length > 1;
  const count = targets.length;
  const unit = drafts ? "封" : "位";
  const title = drafts ? "开发信" : "客户";
  const changed =
    current.length !== ids.length ||
    current.length !== count ||
    current.some(
      (row, index) =>
        row !== targets[index] &&
        customerRevision(row) !== customerRevision(targets[index]),
    );
  const preview =
    targets
      .slice(0, 3)
      .map((c) => c.name || c.email || "未命名客户")
      .join("、") + (count > 3 ? " 等" : "");
  async function remove() {
    if (busy || changed) return;
    if (
      await command(
        deletionRequest(mode, targets),
        many ? `已删除 ${count} ${unit}${title}` : `${title}已删除`,
      )
    ) {
      onDone(new Set(ids));
      close();
    }
  }
  return (
    <Dialog
      title={many ? `删除 ${count} ${unit}${title}` : "删除" + title}
      close={() => {
        if (!busy) close();
      }}
      className="mail-delete-dialog"
    >
      <p className="confirm-copy">
        {drafts
          ? "仅移除当前开发信，客户资料和研究记录会保留在客户中心。"
          : "将删除本地保存的客户资料、研究记录和邮件草稿，已发送的邮件不会从邮箱中删除。"}
      </p>
      <p className="delete-subject">
        {preview}
        {many ? ` · 共 ${count} ${unit}` : ""}
      </p>
      {drafts && <p className="muted">历史版本仍可在往来时间线查看。</p>}
      {changed && (
        <p className="warning" role="alert">
          选择的客户或邮件已变化，请取消后重新核对。
        </p>
      )}
      <div className="dialog-footer">
        <button
          type="button"
          disabled={busy}
          className="button"
          onClick={close}
        >
          取消
        </button>
        <button
          type="button"
          disabled={busy || changed}
          className="button danger"
          onClick={() => void remove()}
        >
          {many ? `删除 ${count}` : "删除"}
        </button>
      </div>
    </Dialog>
  );
}
export type { Selection as DeleteSelection };
