import {
  canDeleteCustomer,
  submitting,
} from "../../../shared/customers/review";
import {
  ArrowLeft,
  ArrowUpRight,
  Building2,
  Check,
  Clock3,
  Globe2,
  Loader2,
  Mail,
  Pencil,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import React, { useMemo } from "react";
import {
  companyForSender,
  latest,
  type AppState,
  type Command,
  type Customer,
} from "../../../shared/domain";
import { displayError } from "../../../shared/error-text";
import { mailTimestamp } from "../../../shared/mail/gmail";
import { api } from "../../bridge";
import { CustomerReplies } from "./CustomerReplies";
import { CustomerProfile } from "./CustomerProfile";
import { CustomerWorkflowPanel } from "./CustomerWorkflow";
import { PaneDivider } from "./ListPreferences";
import { ResearchReport } from "./ResearchReport";
import { navigateSafely } from "../../app/UnsavedChanges";
import { statusNames } from "./CustomerTable";
import type { MailDraft } from "../../../shared/mail/outgoing";
import { deliveryForCustomer } from "../../../shared/mail/resolution";

const MailEditor = React.lazy(() =>
  import("../approval/ReviewPanels").then((m) => ({ default: m.MailEditor })),
);
const CustomerTimeline = React.lazy(() =>
  import("./CustomerTimeline").then((m) => ({ default: m.CustomerTimeline })),
);
const tabs = [
  { id: "profile", icon: Building2, label: "客户资料" },
  { id: "mail", icon: Mail, label: "邮件" },
  { id: "research", icon: Globe2, label: "客户研究" },
  { id: "timeline", icon: Clock3, label: "往来时间线" },
];
type DetailProps = {
  active: Customer;
  state: AppState;
  page: string;
  layout: "mobile" | "split" | "preview";
  account?: string;
  tab: string;
  changeTab: (value: string) => void;
  onBack: () => void;
  onEdit: () => void;
  onDelete: () => void;
  editorDirty: boolean;
  setEditorDirty: (dirty: boolean) => void;
  busy: boolean;
  activeGenerating: boolean;
  activeInWritingQueue: boolean;
  command: (command: Command, message?: string) => Promise<boolean>;
  setToast: (message: string) => void;
  setReplyComposer: (draft: MailDraft) => void;
  requestGenerate: (ids: string[]) => void;
  review: (action: "approve" | "send" | "reject") => void;
};
export function CustomerDetail({
  active,
  state,
  page,
  layout,
  account,
  tab,
  changeTab,
  onBack,
  onEdit,
  onDelete,
  editorDirty,
  setEditorDirty,
  busy,
  activeGenerating,
  activeInWritingQueue,
  command,
  setToast,
  setReplyComposer,
  requestGenerate,
  review,
}: DetailProps) {
  const narrowWorkspaceDetail = layout === "mobile";
  const activeReplies = useMemo(
    () =>
      (state.customerReplies ?? [])
        .filter((r) => r.customerId === active.id)
        .sort(
          (a, b) =>
            mailTimestamp(b.message.date) - mailTimestamp(a.message.date),
        ),
    [state.customerReplies, active.id],
  );
  const unread = activeReplies.filter((reply) => reply.message.unread).length;
  const historicalSend = deliveryForCustomer(state, active);
  return (
    <>
      {!narrowWorkspaceDetail && <PaneDivider />}
      <section className="detail-pane">
        <div className="detail-top">
          {narrowWorkspaceDetail && (
            <button
              type="button"
              className="button review-detail-back"
              autoFocus
              onClick={onBack}
            >
              <ArrowLeft size={15} aria-hidden="true" /> 返回列表
            </button>
          )}
          <span>客户详情</span>
          <button
            className="icon-button"
            aria-label="编辑客户资料"
            title={
              submitting(active.status)
                ? "排队或发送中，暂时不能编辑"
                : "编辑客户资料"
            }
            disabled={editorDirty || submitting(active.status)}
            onClick={onEdit}
          >
            <Pencil size={15} />
          </button>
          <button
            className="icon-button"
            aria-label={page === "review" ? "删除开发信" : "删除客户"}
            title={
              page === "review"
                ? "删除开发信，保留客户资料"
                : submitting(active.status)
                  ? "排队或发送中，先取消再删除"
                  : active.status === "uncertain"
                    ? "请先核查发送结果再删除客户"
                    : "删除客户"
            }
            disabled={
              busy ||
              editorDirty ||
              activeInWritingQueue ||
              (page !== "review" && !canDeleteCustomer(active.status))
            }
            onClick={onDelete}
          >
            <Trash2 size={15} />
          </button>
          {layout === "preview" && (
            <button
              className="icon-button"
              aria-label="关闭预览"
              onClick={onBack}
            >
              <X size={18} />
            </button>
          )}
        </div>
        <div className="detail-customer">
          <span className="avatar large">
            {(active.name || active.email || "客户").slice(0, 1)}
          </span>
          <div>
            <h2>{active.name || active.email || "未命名客户"}</h2>
            {(active.country || active.industry) && (
              <span>
                {active.country}
                {active.country && active.industry && " · "}
                {active.industry}
              </span>
            )}
          </div>
          <span className={`status ${active.status}`}>
            <i />
            {statusNames[active.status]}
          </span>
        </div>
        <div className="detail-tabs">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              className={tab === id ? "selected" : ""}
              onClick={() => {
                if (tab !== id)
                  navigateSafely(() => {
                    setEditorDirty(false);
                    changeTab(id);
                  });
              }}
            >
              <Icon size={14} />
              {label}
              {id === "research" && active.sources.length > 0 && (
                <span>{active.sources.length}</span>
              )}
              {id === "timeline" && unread > 0 && (
                <span className="reply-badge">{unread}</span>
              )}
            </button>
          ))}
        </div>
        <div className="detail-scroll">
          {active.error && (tab === "mail" || tab === "research") && (
            <div className="warning">{displayError(active.error)}</div>
          )}
          {tab !== "profile" &&
            ["failed", "uncertain"].includes(active.status) && (
              <CustomerWorkflowPanel
                key={active.id}
                customer={active}
                state={state}
                command={command}
              />
            )}
          {active.blocked && <div className="warning">此客户已禁止联系</div>}
          {tab === "profile" ? (
            <>
              <CustomerProfile customer={active} />
              <CustomerWorkflowPanel
                key={active.id}
                customer={active}
                state={state}
                command={command}
              />
            </>
          ) : tab === "mail" ? (
            <MailEditor
              key={active.id}
              writing={activeInWritingQueue}
              customer={
                historicalSend
                  ? {
                      ...active,
                      email: historicalSend.to,
                      drafts: [
                        {
                          subject: historicalSend.subject,
                          body: historicalSend.body,
                          version: historicalSend.version,
                          createdAt:
                            historicalSend.submittedAt ||
                            latest(active)?.createdAt ||
                            "",
                        },
                      ],
                    }
                  : active
              }
              company={
                historicalSend?.legacy
                  ? {
                      ...state.company,
                      attachBusinessCard: false,
                    }
                  : (historicalSend?.company ??
                    (latest(active)?.approvedVersion === latest(active)?.version
                      ? latest(active)?.approvedCompany
                      : undefined) ??
                    latest(active)?.company ??
                    companyForSender(
                      state,
                      historicalSend?.from ??
                        (account || state.settings.smtpUser),
                    ))
              }
              senderEmail={
                historicalSend?.from ??
                (state.settings.mailTransport === "google-api"
                  ? account || ""
                  : state.settings.smtpUser)
              }
              busy={busy}
              onDirty={setEditorDirty}
              save={(subject, body, expectedVersion) =>
                command(
                  {
                    type: "edit",
                    id: active.id,
                    subject,
                    body,
                    expectedVersion,
                  },
                  "已保存，需重新审批",
                )
              }
            />
          ) : tab === "timeline" ? (
            <React.Suspense
              fallback={
                <div className="small-empty" role="status">
                  正在打开往来时间线…
                </div>
              }
            >
              <CustomerTimeline
                key={active.id}
                customer={active}
                company={companyForSender(
                  state,
                  account || state.settings.smtpUser,
                )}
                sends={(state.sendRecords ?? []).filter(
                  (record) => record.customerId === active.id,
                )}
                replies={activeReplies}
                manualDrafts={(state.mailDrafts ?? []).filter(
                  (draft) =>
                    draft.customerId === active.id ||
                    draft.priorVersions?.some(
                      (v) => v.customerId === active.id,
                    ),
                )}
                onFollowUp={async (record) => {
                  try {
                    setReplyComposer(
                      await api.mailDraftAction({
                        type: "follow-up",
                        customerId: active.id,
                        sendRecordId: record.id,
                      }),
                    );
                  } catch (e) {
                    setToast(
                      displayError(e instanceof Error ? e.message : String(e)),
                    );
                  }
                }}
                renderReply={(reply) => (
                  <CustomerReplies
                    key={reply.message.id}
                    replies={[reply]}
                    embedded
                    notify={setToast}
                    onReply={async (reply) => {
                      try {
                        const draft = await api.mailDraftAction({
                          type: "reply",
                          account: reply.account,
                          messageId: reply.message.id,
                          customerId: reply.customerId,
                        });
                        setReplyComposer(draft);
                      } catch (e) {
                        setToast(e instanceof Error ? e.message : String(e));
                      }
                    }}
                  />
                )}
              />
            </React.Suspense>
          ) : tab === "research" ? (
            <div className="research">
              {active.research ? (
                <ResearchReport text={active.research} />
              ) : (
                <div className="detail-empty-state">
                  {activeGenerating ? (
                    <Loader2 size={26} className="spin" />
                  ) : (
                    <Globe2 size={26} />
                  )}
                  <h3>
                    {activeGenerating ? "正在分析这位客户" : "还没有客户研究"}
                  </h3>
                  <p>
                    {activeGenerating
                      ? "研究完成后将在这里显示结果。"
                      : "点击下方「研究与写信」，根据已有客户资料生成研究和邮件草稿。"}
                  </p>
                </div>
              )}
              {active.sources.map((s, i) => (
                <a
                  href={s.url}
                  target="_blank"
                  rel="noreferrer"
                  className="source"
                  key={i}
                >
                  <Globe2 size={16} />
                  <div>
                    <strong>{s.title}</strong>
                    <small>
                      {URL.canParse(s.url)
                        ? new URL(s.url).hostname
                        : "来源地址不可用"}{" "}
                      · {new Date(s.fetchedAt).toLocaleDateString()}
                    </small>
                  </div>
                  <ArrowUpRight size={15} />
                </a>
              ))}
            </div>
          ) : null}
        </div>
        {tab !== "timeline" && (
          <div className="detail-actions">
            <div>
              {["review", "approved", "failed", "new"].includes(
                active.status,
              ) && (
                <>
                  {tab === "mail" && latest(active) && (
                    <button
                      className="button"
                      disabled={busy || editorDirty || activeInWritingQueue}
                      onClick={() => review("reject")}
                    >
                      驳回重写
                    </button>
                  )}
                  {tab === "profile" || tab === "research" ? (
                    <button
                      className="button primary"
                      disabled={
                        busy ||
                        editorDirty ||
                        active.blocked ||
                        activeInWritingQueue
                      }
                      onClick={() => requestGenerate([active.id])}
                    >
                      <Sparkles size={15} />
                      {activeInWritingQueue
                        ? activeGenerating
                          ? "正在写信"
                          : "等待写信"
                        : active.research
                          ? "重写开发信"
                          : "研究与写信"}
                    </button>
                  ) : active.status === "approved" ? (
                    <button
                      className="button primary"
                      disabled={
                        busy ||
                        editorDirty ||
                        active.blocked ||
                        activeInWritingQueue
                      }
                      onClick={() => review("send")}
                    >
                      <Send size={15} />
                      发送
                    </button>
                  ) : latest(active) ? (
                    <button
                      className="button primary"
                      disabled={
                        busy ||
                        editorDirty ||
                        active.blocked ||
                        active.status === "failed" ||
                        activeInWritingQueue
                      }
                      onClick={() => review("approve")}
                    >
                      <Check size={16} />
                      批准
                    </button>
                  ) : (
                    <button
                      className="button primary"
                      disabled={busy || active.blocked || activeInWritingQueue}
                      onClick={() => requestGenerate([active.id])}
                    >
                      <Sparkles size={15} />
                      {activeInWritingQueue
                        ? activeGenerating
                          ? "正在写信"
                          : "等待写信"
                        : active.research
                          ? "根据研究写信"
                          : "研究与写信"}
                    </button>
                  )}
                </>
              )}
              {active.status === "queued" && (
                <button
                  className="button"
                  onClick={() =>
                    command({ type: "cancel", ids: [active.id] }, "已取消排队")
                  }
                >
                  取消排队
                </button>
              )}
            </div>
          </div>
        )}
      </section>
    </>
  );
}
