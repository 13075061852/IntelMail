import {
  Ban,
  ChevronRight,
  Plus,
  Send,
  ShieldCheck,
  Users,
} from "lucide-react";
import React, { useMemo } from "react";
import {
  latest,
  type AppState,
  type Customer,
  type SenderAccount,
} from "../../../shared/domain";
import {
  draftDurationLabel,
  draftTimeLabel,
} from "../../../shared/mail/draft-timing";
import { displayError } from "../../../shared/error-text";
import { Select } from "../../components/Select";
import { createCustomerColumnPicker } from "../../../shared/customers/fields";
import { defaultMailAccountColor } from "../../../shared/mail/accounts";
import type { useCustomerWindow } from "./useCustomerWindow";

export const statusNames: Record<Customer["status"], string> = {
  new: "待研究",
  review: "待审批",
  rejected: "待重写",
  approved: "已批准",
  queued: "排队中",
  sending: "发送中",
  sent: "已发送",
  failed: "失败",
  uncertain: "待核查",
};
/** The send center shows where each mail stands in time, not just its status. */
function queueTimeLabel(customer: Customer, accountPauseReason?: string) {
  if (customer.status === "sent" && customer.sentAt)
    return draftTimeLabel(customer.sentAt);
  if (customer.status === "sending") return "正在发送";
  if (customer.status === "queued") {
    if (customer.sendRetry)
      return `待补发 · 第 ${customer.sendRetry.attempts} 次失败 · ${displayError(customer.error)}`;
    return accountPauseReason || "等待发送";
  }
  if (customer.status === "failed" || customer.status === "uncertain")
    return (
      displayError(customer.error) ||
      (customer.status === "failed" ? "发送失败" : "结果待核查")
    );
  return "";
}
type TableProps = {
  page: string;
  state: AppState;
  active?: Customer;
  base: Customer[];
  rows: Customer[];
  senderAccounts: SenderAccount[];
  queueSenderFilter: string;
  setQueueSenderFilter: (value: string) => void;
  query: string;
  deferredQuery: string;
  selected: Set<string>;
  setSelected: React.Dispatch<React.SetStateAction<Set<string>>>;
  customerWindow: ReturnType<typeof useCustomerWindow>;
  pick: (customer: Customer) => void;
  onAdd: () => void;
  onDemo: () => void;
};
export function CustomerTable({
  page,
  state,
  active,
  base,
  rows,
  senderAccounts,
  queueSenderFilter,
  setQueueSenderFilter,
  query,
  deferredQuery,
  selected,
  setSelected,
  customerWindow,
  pick,
  onAdd,
  onDemo,
}: TableProps) {
  const customersWithReplies = useMemo(
    () => new Set(state?.customerReplies?.map((reply) => reply.customerId)),
    [state?.customerReplies],
  );
  const queueSenderOptions = useMemo(() => {
    if (page !== "queue") return [];
    const senders = Array.from(
      new Set(
        [
          ...senderAccounts.map((account) => account.email),
          ...base.map((c) => c.senderAccount),
        ]
          .filter((email): email is string => !!email)
          .map((email) => email.trim()),
      ),
    ).sort((a, b) => a.localeCompare(b));
    return [
      { value: "all", label: "发件账号" },
      ...senders.map((email) => ({
        value: email.toLowerCase(),
        label: email,
      })),
      ...(base.some((customer) => !customer.senderAccount)
        ? [{ value: "unassigned", label: "未设置发件账号" }]
        : []),
    ];
  }, [base, senderAccounts, page]);
  const senderColorByEmail = useMemo(
    () =>
      new Map(
        senderAccounts.map((account) => [
          account.email.toLowerCase(),
          account.color || defaultMailAccountColor(account.id),
        ]),
      ),
    [senderAccounts],
  );
  const pickCustomerListColumns = useMemo(createCustomerColumnPicker, []);
  const customerColumns = useMemo(
    () =>
      page === "customers" ? pickCustomerListColumns(state.customers) : [],
    [state.customers, page, pickCustomerListColumns],
  );
  const toggle = (id: string) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  // The send center drops its secondary columns while a mail is open beside it.
  const queueMeta = page === "queue" && !active;
  // Columns are picked from data the current list actually has, so empty or
  // redundant fields never take space.
  const listColumns = page === "customers" ? customerColumns : [];
  const columnCount =
    4 +
    listColumns.length +
    (page === "review" || page === "queue" ? 2 : 0) +
    (queueMeta ? 3 : 0);
  const allSelected =
    rows.length > 0 && rows.every((customer) => selected.has(customer.id));
  return (
    <div
      className="table-scroll"
      ref={customerWindow.ref}
      onScroll={customerWindow.onScroll}
    >
      <table
        className={`virtual-customer-table ${page === "customers" ? "customer-data-table" : page === "queue" ? "queue-data-table" : ""}`}
        aria-rowcount={rows.length + 1}
        style={
          page === "customers"
            ? {
                minWidth: 320 + listColumns.length * 140,
              }
            : page === "queue"
              ? { minWidth: 1114 }
              : undefined
        }
      >
        <thead>
          <tr>
            <th className="check-col">
              <input
                type="checkbox"
                aria-label="全选当前列表"
                ref={(el) => {
                  if (el)
                    el.indeterminate =
                      rows.some((c) => selected.has(c.id)) && !allSelected;
                }}
                checked={allSelected}
                disabled={query.trim().toLowerCase() !== deferredQuery}
                onChange={(e) =>
                  setSelected(
                    e.target.checked
                      ? new Set(rows.map((c) => c.id))
                      : new Set(),
                  )
                }
              />
            </th>
            <th>客户</th>
            {page === "queue" && (
              <>
                <th>邮件主题</th>
                <th className="meta-col queue-sender-column">
                  <Select
                    ariaLabel="按发件邮箱筛选"
                    menuMinWidth={240}
                    className="queue-sender-header-select"
                    value={queueSenderFilter}
                    onChange={setQueueSenderFilter}
                    options={queueSenderOptions}
                  />
                </th>
              </>
            )}
            {listColumns.map((column) => (
              <th
                className="meta-col"
                key={column.label}
                style={{ width: 140 }}
              >
                {column.label}
              </th>
            ))}
            {page === "review" && (
              <>
                <th className="meta-col">生成时间</th>
                <th className="meta-col">用时</th>
              </>
            )}
            {queueMeta && (
              <>
                <th className="meta-col">收件邮箱</th>
                <th className="meta-col queue-result-col">
                  发送时间 / 失败原因
                </th>
                <th className="meta-col">用时</th>
              </>
            )}
            <th>状态</th>
            <th className="end-col" />
          </tr>
        </thead>
        <tbody>
          {customerWindow.before > 0 && (
            <tr aria-hidden="true" className="customer-spacer">
              <td
                colSpan={columnCount}
                style={{ height: customerWindow.before }}
              />
            </tr>
          )}
          {rows
            .slice(customerWindow.start, customerWindow.end)
            .map((c, offset) => {
              const index = customerWindow.start + offset;
              const accountPause =
                c.status === "queued" && c.senderAccountId
                  ? state.pausedMailSenders?.[c.senderAccountId]
                  : undefined;
              const accountStatus = accountPause
                ? `${accountPause.retryAt ? "账号待自动恢复" : "账号已暂停"} · ${accountPause.reason}`
                : undefined;
              const queueError = displayError(c.error) || accountStatus;
              return (
                <tr
                  key={c.id}
                  className={active?.id === c.id ? "active-row" : ""}
                  tabIndex={0}
                  data-customer-index={index}
                  aria-rowindex={index + 2}
                  aria-selected={active?.id === c.id}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && e.target === e.currentTarget)
                      pick(c);
                    let next = -1;
                    if (e.key === "ArrowDown") next = index + 1;
                    if (e.key === "ArrowUp") next = index - 1;
                    if (
                      e.key === "Tab" &&
                      !e.shiftKey &&
                      e.target !== e.currentTarget &&
                      index + 1 === customerWindow.end
                    )
                      next = index + 1;
                    if (
                      e.key === "Tab" &&
                      e.shiftKey &&
                      e.target === e.currentTarget &&
                      index === customerWindow.start
                    )
                      next = index - 1;
                    if (next >= 0 && next < rows.length) {
                      e.preventDefault();
                      customerWindow.reveal(next, true);
                    }
                  }}
                  onClick={() => pick(c)}
                >
                  <td onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label={`选择 ${c.name}`}
                      checked={selected.has(c.id)}
                      onChange={() => toggle(c.id)}
                    />
                  </td>
                  <td>
                    <div className="customer-cell">
                      <div>
                        <strong title={c.name}>
                          {c.name || c.email || "未命名客户"}
                          {customersWithReplies.has(c.id) && (
                            <span
                              className="customer-reply-dot"
                              title="有客户回复"
                              aria-label="有客户回复"
                            />
                          )}
                          {c.blocked && <Ban size={12} />}
                        </strong>
                        <small>{c.contact || c.email}</small>
                      </div>
                    </div>
                  </td>
                  {page === "queue" && (
                    <>
                      <td className="meta-cell queue-subject-cell">
                        <span title={latest(c)?.subject ?? ""}>
                          {latest(c)?.subject ?? ""}
                        </span>
                      </td>
                      <td className="meta-cell">
                        <span
                          className="sender-account-cell"
                          title={c.senderAccount || "未设置"}
                          style={
                            c.senderAccount
                              ? ({
                                  "--sender-color":
                                    senderColorByEmail.get(
                                      c.senderAccount.toLowerCase(),
                                    ) ||
                                    defaultMailAccountColor(c.senderAccount),
                                } as React.CSSProperties)
                              : undefined
                          }
                        >
                          {c.senderAccount && <i aria-hidden="true" />}
                          {c.senderAccount || "未设置"}
                        </span>
                      </td>
                    </>
                  )}
                  {listColumns.map((column) => (
                    <td className="meta-cell" key={column.label}>
                      <span>{column.values.get(c.id) ?? ""}</span>
                    </td>
                  ))}
                  {page === "review" && (
                    <>
                      <td className="meta-cell">
                        <span>
                          {latest(c)
                            ? draftTimeLabel(latest(c)!.createdAt)
                            : ""}
                        </span>
                      </td>
                      <td className="meta-cell">
                        <span>{draftDurationLabel(latest(c)?.durationMs)}</span>
                      </td>
                    </>
                  )}
                  {queueMeta && (
                    <>
                      <td className="meta-cell">
                        <span>{c.email}</span>
                      </td>
                      <td className="meta-cell">
                        <span
                          className={
                            queueError ? "queue-error-text" : undefined
                          }
                          title={queueError}
                          tabIndex={queueError ? 0 : undefined}
                        >
                          {queueTimeLabel(c, accountStatus)}
                        </span>
                      </td>
                      <td className="meta-cell">
                        <span>{draftDurationLabel(latest(c)?.durationMs)}</span>
                      </td>
                    </>
                  )}
                  <td>
                    <span className={`status ${c.status}`}>
                      <i />
                      {statusNames[c.status]}
                    </span>
                  </td>
                  <td>
                    <ChevronRight className="row-arrow" size={15} />
                  </td>
                </tr>
              );
            })}
          {customerWindow.after > 0 && (
            <tr aria-hidden="true" className="customer-spacer">
              <td
                colSpan={columnCount}
                style={{ height: customerWindow.after }}
              />
            </tr>
          )}
        </tbody>
      </table>
      {rows.length === 0 && (
        <div className="empty">
          {page === "queue" ? (
            <Send size={28} />
          ) : page === "review" ? (
            <ShieldCheck size={28} />
          ) : (
            <Users size={28} />
          )}
          <h3>
            {query
              ? "没有匹配结果"
              : page === "queue"
                ? "暂无发送任务"
                : page === "review"
                  ? "暂无待审批邮件"
                  : "还没有客户"}
          </h3>
          {page !== "queue" && (
            <button className="button" onClick={onAdd}>
              <Plus size={15} />
              添加客户
            </button>
          )}
          {!state.customers.length && page !== "queue" && (
            <button className="text-button" onClick={onDemo}>
              查看示例
            </button>
          )}
        </div>
      )}
    </div>
  );
}
