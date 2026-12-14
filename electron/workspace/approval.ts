import {
  applyCommand,
  companyForSender,
  type AppState,
  type SenderAccount,
} from "../../shared/domain.js";
import {
  validateReview,
  type DeliveryCommand,
} from "../../shared/mail/approval.js";

/** IPC approvals are always bound to a saved account and to the exact reviewed batch. */
export function approveDelivery(
  state: AppState,
  command: DeliveryCommand,
  senders: readonly SenderAccount[],
  isWriting: (id: string) => boolean,
) {
  const sender = senders.find((s) => s.id === command.senderAccountId);
  if (!sender) throw new Error("请选择一个已保存且可发送的邮箱账号");
  const company = companyForSender(state, sender.email);
  validateReview(state, command, sender, company, isWriting);
  const next = applyCommand({ ...state, company }, command);
  next.company = state.company;
  const ids = new Set(command.ids);
  for (const c of next.customers)
    if (ids.has(c.id)) {
      if (c.status !== "queued")
        throw new Error("邮件未通过发送校验，请重新核对");
      c.senderAccount = sender.email;
      c.senderAccountId = sender.id;
    }
  return next;
}
