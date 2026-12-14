import type { AppState } from "../domain.js";
import { log, auditBatch } from "../audit.js";
import { hasBoundApproval } from "./approval.js";
import { plain } from "../state-edit.js";

/** A pre-upgrade queue without a reviewed sender must never pick today's default. */
export function reviewUnboundApprovals(state: AppState) {
  let count = 0;
  for (const [index, c] of plain(state.customers).entries()) {
    if (
      (c.status !== "queued" && c.status !== "approved") ||
      hasBoundApproval(c)
    )
      continue;
    const row = state.customers[index];
    row.status = row.drafts.length ? "review" : "new";
    row.error =
      "原审批未完整记录发件账号、公司资料或收件人，请核对后重新审批。";
    delete row.sendRetry;
    const draft = row.drafts.at(-1);
    if (draft) delete draft.approvedVersion;
    count++;
  }
  if (count)
    log(state, "需要重新审批", count + " 封邮件缺少完整审批记录，已退出队列");
}

/** A crash and a restored snapshot have the same uncertainty about a submission. */
export function recoverInterruptedMail(state: AppState) {
  const audit = auditBatch();
  const message =
    "提交邮件时操作中断，请在服务商的已发送邮件中核查，勿直接重发。";
  for (const draft of state.mailDrafts ?? []) {
    if (draft.status !== "sending") continue;
    draft.status = "uncertain";
    delete draft.approvedVersion;
    draft.error = message;
    audit.record("手动邮件待核查", draft.id);
  }
  for (const record of state.sendRecords ?? []) {
    if (record.status !== "sending") continue;
    record.status = "uncertain";
    record.failureReason = message;
  }
  for (const customer of state.customers) {
    if (customer.status !== "sending") continue;
    customer.status = "uncertain";
    delete customer.sendRetry;
    const draft = customer.drafts.at(-1);
    if (draft) delete draft.approvedVersion;
    customer.error = message;
    audit.record("待核查", message, customer.id);
  }
  audit.commit(state);
}
