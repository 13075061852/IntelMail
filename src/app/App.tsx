import { customerRevision } from "../../shared/customers/review";
import {
  ArrowDownToLine,
  CheckCheck,
  Loader2,
  Plus,
  Search,
  Send,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { latest, type Customer } from "../../shared/domain";
import { QueueControls, QueuePolicy } from "../features/mail/QueueControls";
import { isMailQueuePaused } from "../../shared/mail/queue";
import { TemplatePicker } from "../features/approval/TemplatePicker";
import type { ContentLanguage } from "../../shared/content-languages";
import { displayError } from "../../shared/error-text";
import { api, isDesktop } from "../bridge";
import { CustomerForm } from "../features/customers/CustomerForm";
import { ImportCustomers } from "../features/customers/ImportCustomers";
import { LeadDiscovery, useLeadJob } from "../features/customers/LeadDiscovery";
import { LeadProgressBar } from "../features/customers/LeadProgress";
import { ApprovalPanel } from "../features/approval/ApprovalPanel";
import { Dialog } from "../components/Dialog";
import {
  GenerationProgressPanel,
  useGenerationProgress,
} from "../features/approval/GenerationProgress";
import { useMailbox } from "../features/mail/useMailbox";
import { useCustomerWindow } from "../features/customers/useCustomerWindow";
import { UnsavedChanges, navigateSafely } from "./UnsavedChanges";
import { UpdatePrompt } from "./updates/UpdatePrompt";
import { CustomerTable } from "../features/customers/CustomerTable";
import { Sidebar, pageTitle, isWebsitePage } from "./Sidebar";
import { useWorkspace, useSenders } from "./useWorkspace";
import { useWorkspaceLayout } from "./useWorkspaceLayout";
import { useCustomerList } from "../features/customers/useCustomerList";
import { useWebsiteCount } from "../features/website/useWebsiteCount";
import { CustomerDetail } from "../features/customers/CustomerDetail";
import {
  DeleteCustomers,
  type DeleteSelection,
} from "../features/customers/DeleteCustomers";

const MailboxPage = React.lazy(() => import("../features/mail/MailboxPage"));
const CompanyForm = React.lazy(() =>
  import("../features/settings/SettingsPage").then((m) => ({
    default: m.CompanyForm,
  })),
);
const MailComposer = React.lazy(() =>
  import("../features/mail/MailComposer").then((m) => ({
    default: m.MailComposer,
  })),
);
const WebsiteInquiriesPage = React.lazy(() =>
  import("../features/website/WebsiteInquiriesPage").then((m) => ({
    default: m.WebsiteInquiriesPage,
  })),
);
const EmailTemplatesPage = React.lazy(() =>
  import("../features/catalog/EmailTemplatesPage").then((m) => ({
    default: m.EmailTemplatesPage,
  })),
);
const SettingsForm = React.lazy(() =>
  import("../features/settings/SettingsPage").then((m) => ({
    default: m.SettingsForm,
  })),
);
const QueueSummary = React.lazy(() =>
  import("../features/approval/ReviewPanels").then((m) => ({
    default: m.QueueSummary,
  })),
);
const ProductCatalogPage = React.lazy(() =>
  import("../features/catalog/ProductCatalogPage").then((m) => ({
    default: m.ProductCatalogPage,
  })),
);
/** Each always-open pane remembers its own last opened customer. */
const PAGE_FOCUS: Record<string, string> = {
  customers: "intelmail.customerFocus",
  review: "intelmail.reviewFocus",
};
const focusKey = (page: string) =>
  PAGE_FOCUS[page] ?? "intelmail.customerFocus";
export function App() {
  const mailbox = useMailbox();
  const websitePending = useWebsiteCount("list");
  const {
    state,
    busy,
    loadError,
    toast,
    setToast,
    operationError,
    setOperationError,
    refresh,
    run,
    command,
  } = useWorkspace();
  const { senderAccounts, queueSenderId, setQueueSenderId } = useSenders(
    state?.settings,
    mailbox.account,
  );
  const [queueSenderFilter, setQueueSenderFilter] = useState("all");
  const [page, setPage] = useState("customers");
  const websiteChatUnread = useWebsiteCount(
    "chat-threads",
    page === "website-chat",
  );
  const [websiteOpened, setWebsiteOpened] = useState(false);
  const [reviewDetailOpen, setReviewDetailOpen] = useState(false);
  const reviewReturnFocus = useRef<string | undefined>(undefined);
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(() => new Set<string>());
  // The customer pane stays open, so the last customer opened is remembered.
  const [activeId, setActiveId] = useState<string | undefined>(
    () => localStorage.getItem("intelmail.customerFocus") ?? undefined,
  );
  const [modal, setModal] = useState<
    | "import"
    | "import-file"
    | "lead-discovery"
    | "reject"
    | "approve"
    | "send"
    | "template-select"
    | null
  >(null);
  const [customerEdit, setCustomerEdit] = useState<Customer>();
  const [deletion, setDeletion] = useState<DeleteSelection>();
  const [pendingGenerateIds, setPendingGenerateIds] = useState<string[]>([]);
  const generationProgress = useGenerationProgress();
  const writingIds = useMemo(
    () =>
      new Set(
        generationProgress?.running
          ? [...generationProgress.active, ...generationProgress.pending].map(
              (task) => task.customerId,
            )
          : [],
      ),
    [generationProgress],
  );
  const readyGenerateIds = pendingGenerateIds.filter(
    (id) => !writingIds.has(id),
  );
  const leadJob = useLeadJob();
  const [dismissedLead, setDismissedLead] = useState<string>();
  const [tab, setTab] = useState("mail");
  useEffect(() => {
    if (tab === "timeline" && mailbox.account)
      void api.gmailSent().catch(() => {});
  }, [mailbox.account, tab]);
  /** Set when a generation task asks to open one customer across a page change. */
  const locateTarget = useRef<string | undefined>(undefined);
  const [editorDirty, setEditorDirty] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const { windowWidth, toolbarRef } = useWorkspaceLayout(page);
  const [replyComposer, setReplyComposer] =
    useState<import("../../shared/mail/outgoing").MailDraft>();
  useEffect(
    () =>
      api.onMailboxOpen(() => {
        navigateSafely(() => {
          setEditorDirty(false);
          setPage("inbox");
          setActiveId(undefined);
        });
      }),
    [],
  );
  /** A customer holding a draft is reviewed in the approval center, not the list. */
  const reviewable = (id: string) => {
    const customer = state?.customers.find((c) => c.id === id);
    if (!customer || !latest(customer)) return false;
    return ["review", "approved"].includes(customer.status);
  };
  useEffect(() => {
    setSelected(new Set());
    // A located customer wins over the remembered one when the page changes.
    const located = locateTarget.current;
    locateTarget.current = undefined;
    setReviewDetailOpen(
      ["customers", "review", "queue"].includes(page) && !!located,
    );
    setActiveId(
      located ??
        (PAGE_FOCUS[page]
          ? (localStorage.getItem(PAGE_FOCUS[page]) ?? undefined)
          : undefined),
    );
    setTab("mail");
    setQuery("");
    setFilter("all");
  }, [page]);
  const generate = (
    ids: string[],
    templateIds: string[],
    targetLanguage: ContentLanguage | undefined,
    extraFields: string[],
  ) => {
    void api
      .generate(ids, templateIds, targetLanguage, extraFields)
      .then((result) =>
        setToast(result === "queued" ? "已追加到写信队列" : "任务已结束"),
      )
      .catch((e) => setOperationError(displayError(e.message)))
      .finally(() => void refresh());
  };
  const requestGenerate = (ids: string[]) => {
    const readyIds = ids.filter((id) => !writingIds.has(id));
    if (!readyIds.length) return;
    setPendingGenerateIds(readyIds);
    setModal("template-select");
  };
  const closeTemplateSelection = () => {
    setModal(null);
    setPendingGenerateIds([]);
  };
  const {
    rows,
    base,
    deferredQuery,
    reviewCount,
    all,
    chosen,
    generateIds,
    approveIds,
    sendIds,
    cancelIds,
    deletable,
  } = useCustomerList({
    customers: state?.customers,
    page,
    query,
    filter,
    queueSenderFilter,
    selected,
    writingIds,
  });
  useEffect(() => {
    setSelected(new Set());
  }, [query, filter, queueSenderFilter]);
  const customerWindow = useCustomerWindow(
    rows.length,
    JSON.stringify([page, filter, deferredQuery, queueSenderFilter]),
  );
  const wide = windowWidth > 1100;
  const permanent = page === "customers" || page === "review";
  const narrowWorkspace =
    !wide && ["customers", "review", "queue"].includes(page);
  const picked = rows.find((customer) => customer.id === activeId);
  const active =
    narrowWorkspace && !reviewDetailOpen
      ? undefined
      : permanent && wide
        ? (picked ?? rows[0])
        : picked;
  const narrowWorkspaceDetail = narrowWorkspace && !!active;
  const revealCustomer = useRef(customerWindow.reveal);
  revealCustomer.current = customerWindow.reveal;
  useLayoutEffect(() => {
    if (narrowWorkspaceDetail) return;
    const restoreFocus = narrowWorkspace
      ? reviewReturnFocus.current
      : undefined;
    reviewReturnFocus.current = undefined;
    if (restoreFocus || (!narrowWorkspace && activeId))
      revealCustomer.current(
        rows.findIndex(
          (customer) => customer.id === (restoreFocus ?? activeId),
        ),
        !!restoreFocus,
      );
    // Reveal explicit selections without pulling the scroll position back on list refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeId,
    customerWindow.ready,
    page,
    narrowWorkspace,
    narrowWorkspaceDetail,
  ]);
  if (!state && loadError)
    return (
      <div role="alert" className="loading">
        {loadError}
        <button className="button" onClick={() => void refresh()}>
          重新加载
        </button>
      </div>
    );
  if (!state)
    return (
      <div className="loading">
        <Loader2 className="spin" /> 正在打开工作区
      </div>
    );
  // An empty workspace keeps the full width so the list can show its own hints.
  const showDetail = permanent ? wide && base.length > 0 : !!active;
  const activeGenerating =
    !!generationProgress?.running &&
    generationProgress.active.some((task) => task.customerId === active?.id);
  const activeInWritingQueue = !!active && writingIds.has(active.id);
  const composerCustomer =
    replyComposer &&
    all.find((customer) => customer.id === replyComposer.customerId);
  const composerReply =
    replyComposer?.replyMessageId &&
    state.customerReplies?.find(
      (reply) =>
        reply.customerId === replyComposer.customerId &&
        reply.message.id === replyComposer.replyMessageId &&
        reply.account === replyComposer.account,
    );
  const composerSend =
    replyComposer?.followUpSendId &&
    state.sendRecords?.find(
      (record) =>
        record.customerId === replyComposer.customerId &&
        record.id === replyComposer.followUpSendId,
    );
  const title = pageTitle(page);
  const switchPage = (p: string) =>
    navigateSafely(() => {
      setEditorDirty(false);
      if (isWebsitePage(p)) setWebsiteOpened(true);
      setReviewDetailOpen(false);
      setPage(p);
      setActiveId(undefined);
    });
  const pick = (c: Customer) =>
    navigateSafely(() => {
      setEditorDirty(false);
      if (narrowWorkspace) setReviewDetailOpen(true);
      setActiveId(c.id);
      localStorage.setItem(focusKey(page), c.id);
      setTab("mail");
    });
  return (
    <div
      className={`app ${collapsed ? "compact" : ""} ${isDesktop ? "desktop-shell" : ""}`}
    >
      <Sidebar
        page={page}
        switchPage={switchPage}
        mailbox={mailbox}
        collapsed={collapsed}
        setCollapsed={setCollapsed}
        companyName={state.company.name}
        websitePending={websitePending.count}
        websiteChatUnread={websiteChatUnread.count}
        reviewCount={reviewCount}
      />
      <main>
        <React.Suspense
          fallback={
            <div className="loading">
              <Loader2 className="spin" />
              正在打开页面
            </div>
          }
        >
          {["review", "customers", "queue"].includes(page) ? (
            <>
              <section className="page-heading">
                <div>
                  <h1>
                    {title}
                    <span className="heading-count">{base.length}</span>
                  </h1>
                </div>
                <div className="heading-actions">
                  {page === "queue" ? (
                    <QueueControls state={state} command={command} />
                  ) : (
                    <>
                      {isDesktop && !state.demo && (
                        <button
                          type="button"
                          className="button"
                          title="客户开发（试用）"
                          onClick={() => setModal("lead-discovery")}
                        >
                          <Sparkles size={15} />
                          客户开发
                        </button>
                      )}
                      <button
                        className="button"
                        onClick={() => setModal("import-file")}
                      >
                        <ArrowDownToLine size={15} />
                        导入客户
                      </button>
                      <button
                        className="button primary"
                        onClick={() => setModal("import")}
                      >
                        <Plus size={16} />
                        添加客户
                      </button>
                    </>
                  )}
                </div>
              </section>
              {generationProgress && (
                <GenerationProgressPanel
                  key={generationProgress.jobId}
                  progress={generationProgress}
                  model={state.settings}
                  onLocate={(id) => {
                    navigateSafely(() => {
                      const target = reviewable(id) ? "review" : "customers";
                      setEditorDirty(false);
                      if (page !== target) locateTarget.current = id;
                      setReviewDetailOpen(true);
                      setPage(target);
                      setFilter("all");
                      setQuery("");
                      setActiveId(id);
                      localStorage.setItem(focusKey(target), id);
                      setTab("mail");
                    });
                  }}
                />
              )}
              {page === "customers" &&
                !state.demo &&
                leadJob &&
                leadJob.jobId !== dismissedLead && (
                  <LeadProgressBar
                    key={leadJob.jobId}
                    job={leadJob}
                    onDismiss={() => setDismissedLead(leadJob.jobId)}
                    onOpen={() => setModal("lead-discovery")}
                    onStop={() =>
                      void run(() => api.cancelLeadDiscovery(leadJob.jobId))
                    }
                  />
                )}
              {page === "queue" && <QueuePolicy state={state} />}
              {page === "queue" &&
                Object.entries(state.pausedMailSenders ?? {}).map(
                  ([id, sender]) => (
                    <div className="queue-account-pause" key={id}>
                      <span>
                        <strong>
                          {sender.email}{" "}
                          {sender.retryAt ? "连接异常，待自动恢复" : "已暂停"}
                        </strong>{" "}
                        · {sender.reason}
                      </span>
                      <button
                        className="button"
                        type="button"
                        onClick={() =>
                          command({ type: "resume-mail-sender", id })
                        }
                      >
                        恢复账号
                      </button>
                    </div>
                  ),
                )}
              <div
                className={`content-workspace${narrowWorkspaceDetail ? " review-detail-only" : ""}`}
              >
                <section
                  className={`list-pane ${showDetail ? "with-detail" : ""}`}
                >
                  <div className="list-toolbar" ref={toolbarRef}>
                    <div className="list-toolbar-filters">
                      <div className="tabs">
                        {(page === "review"
                          ? [
                              ["all", "全部"],
                              ["review", "待审批"],
                              ["approved", "已批准"],
                            ]
                          : page === "customers"
                            ? [
                                ["all", "全部客户"],
                                ["new", "待研究"],
                                ["review", "待审批"],
                              ]
                            : [
                                ["all", "全部"],
                                ["queued", "排队中"],
                                ["sending", "发送中"],
                                ["sent", "已发送"],
                                ["uncertain", "待核查"],
                                ["failed", "发送失败"],
                              ]
                        ).map(([id, label]) => (
                          <button
                            key={id}
                            className={filter === id ? "selected" : ""}
                            onClick={() => {
                              setFilter(id);
                              setSelected(new Set());
                            }}
                          >
                            {label}
                            {id === "review" && <span>{reviewCount}</span>}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="search">
                      <Search size={15} />
                      <input
                        aria-label="搜索客户"
                        placeholder={
                          page === "queue"
                            ? "搜索客户、主题或邮箱…"
                            : "搜索客户…"
                        }
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                      />
                    </div>
                  </div>
                  <CustomerTable
                    page={page}
                    state={state}
                    active={active}
                    rows={rows}
                    base={base}
                    senderAccounts={senderAccounts}
                    queueSenderFilter={queueSenderFilter}
                    setQueueSenderFilter={setQueueSenderFilter}
                    query={query}
                    deferredQuery={deferredQuery}
                    selected={selected}
                    setSelected={setSelected}
                    customerWindow={customerWindow}
                    pick={pick}
                    onAdd={() => setModal("import")}
                    onDemo={() =>
                      void command({ type: "demo" }, "已载入示例数据")
                    }
                  />
                  {selected.size > 0 && (
                    <div className="selection-bar">
                      <span>已选 {selected.size} 项</span>
                      <div>
                        {page === "queue" ? (
                          cancelIds.length > 0 && (
                            <button
                              disabled={busy}
                              onClick={() =>
                                void run(
                                  () =>
                                    api.command({
                                      type: "cancel",
                                      ids: cancelIds,
                                    }),
                                  "已取消排队",
                                ).then((ok) => ok && setSelected(new Set()))
                              }
                            >
                              <XCircle size={14} />
                              取消排队 {cancelIds.length}
                            </button>
                          )
                        ) : (
                          <>
                            {approveIds.length > 0 && (
                              <button
                                disabled={
                                  busy ||
                                  editorDirty ||
                                  approveIds.some((id) => writingIds.has(id))
                                }
                                title={
                                  approveIds.some((id) => writingIds.has(id))
                                    ? "请等待写信完成"
                                    : undefined
                                }
                                onClick={() => {
                                  setOperationError("");
                                  setModal("approve");
                                }}
                              >
                                <CheckCheck size={15} />
                                批准 {approveIds.length}
                              </button>
                            )}
                            {sendIds.length > 0 && (
                              <button
                                disabled={
                                  busy ||
                                  editorDirty ||
                                  sendIds.some((id) => writingIds.has(id))
                                }
                                onClick={() => {
                                  setOperationError("");
                                  setModal("send");
                                }}
                              >
                                <Send size={14} />
                                发送 {sendIds.length}
                              </button>
                            )}
                            <button
                              disabled={
                                busy || editorDirty || !generateIds.length
                              }
                              onClick={() => requestGenerate(generateIds)}
                            >
                              <Sparkles size={14} />
                              研究与写信
                            </button>
                            {page === "review" ? (
                              <button
                                className="selection-delete"
                                disabled={
                                  busy ||
                                  editorDirty ||
                                  chosen.some((c) => writingIds.has(c.id))
                                }
                                title="仅删除开发信，保留客户资料"
                                onClick={() =>
                                  setDeletion({
                                    mode: "draft-delete",
                                    ids: chosen.map((c) => c.id),
                                  })
                                }
                              >
                                <Trash2 size={14} />
                                删除开发信 {chosen.length}
                              </button>
                            ) : (
                              <button
                                className="selection-delete"
                                disabled={
                                  busy ||
                                  editorDirty ||
                                  !deletable.length ||
                                  deletable.some((c) => writingIds.has(c.id))
                                }
                                title={
                                  deletable.length < chosen.length
                                    ? "排队、发送中或待核查的客户不能删除"
                                    : "批量删除客户"
                                }
                                onClick={() =>
                                  setDeletion({
                                    mode: "customer-delete",
                                    ids: deletable.map((c) => c.id),
                                  })
                                }
                              >
                                <Trash2 size={14} />
                                删除 {deletable.length}
                              </button>
                            )}
                          </>
                        )}
                        <button
                          className="icon-button"
                          aria-label="取消选择"
                          onClick={() => setSelected(new Set())}
                        >
                          <X size={14} />
                        </button>
                      </div>
                    </div>
                  )}
                  <footer
                    className={`list-footer${page === "queue" ? " queue-list-footer" : ""}`}
                  >
                    <span>
                      {rows.length} {page === "queue" ? "封邮件" : "位客户"}
                    </span>
                    {page === "queue" ? (
                      <QueueSummary paused={isMailQueuePaused(state)} />
                    ) : (
                      state.demo && (
                        <button
                          className="button"
                          type="button"
                          onClick={() =>
                            void command(
                              { type: "clearDemo" },
                              "已退出示例，原数据已保留",
                            )
                          }
                        >
                          退出示例 · 修改不保存
                        </button>
                      )
                    )}
                  </footer>
                </section>
                {active ? (
                  <CustomerDetail
                    key={active.id}
                    active={active}
                    state={state}
                    page={page}
                    layout={
                      narrowWorkspaceDetail
                        ? "mobile"
                        : permanent && wide
                          ? "split"
                          : "preview"
                    }
                    account={mailbox.account}
                    tab={tab}
                    changeTab={setTab}
                    onBack={() =>
                      navigateSafely(() => {
                        setEditorDirty(false);
                        if (narrowWorkspaceDetail) {
                          reviewReturnFocus.current = active.id;
                          setReviewDetailOpen(false);
                        } else setActiveId(undefined);
                      })
                    }
                    onEdit={() => navigateSafely(() => setCustomerEdit(active))}
                    onDelete={() =>
                      setDeletion({
                        mode:
                          page === "review"
                            ? "draft-delete"
                            : "customer-delete",
                        ids: [active.id],
                      })
                    }
                    editorDirty={editorDirty}
                    setEditorDirty={setEditorDirty}
                    activeGenerating={activeGenerating}
                    activeInWritingQueue={activeInWritingQueue}
                    command={command}
                    busy={busy}
                    setToast={setToast}
                    setReplyComposer={setReplyComposer}
                    requestGenerate={requestGenerate}
                    review={(action) => {
                      setSelected(new Set([active.id]));
                      setOperationError("");
                      setModal(action);
                    }}
                  />
                ) : page === "customers" && showDetail ? (
                  <section className="detail-pane detail-placeholder">
                    <span>还没有客户，先导入名单或添加一个客户</span>
                  </section>
                ) : null}
              </div>
            </>
          ) : isWebsitePage(page) ? null : page === "templates" ? (
            <EmailTemplatesPage
              templates={state.emailTemplates ?? []}
              command={(value) =>
                command(
                  value,
                  value.type === "template-delete"
                    ? "模板已删除"
                    : "模板已保存",
                )
              }
            />
          ) : page === "products" ? (
            <ProductCatalogPage />
          ) : page === "company" ? (
            <CompanyForm
              key={String(state.demo)}
              state={state}
              save={(company, account) =>
                command(
                  { type: "company", company, ...(account ? { account } : {}) },
                  "公司资料已保存",
                )
              }
            />
          ) : page === "settings" ? (
            <SettingsForm
              key={String(state.demo)}
              state={state}
              busy={busy}
              clearDemo={() => {
                if (
                  window.confirm("退出示例并恢复原工作区？示例修改不会保存。")
                )
                  command({ type: "clearDemo" }, "已进入真实工作区");
              }}
              save={(settings, apiKey, smtpPassword) =>
                run(
                  () =>
                    api.command({
                      type: "settings",
                      settings,
                      apiKey,
                      smtpPassword,
                    }),
                  "设置已保存",
                )
              }
            />
          ) : (
            <MailboxPage snapshot={mailbox} customers={state.customers} />
          )}
          {websiteOpened && (
            <React.Activity mode={isWebsitePage(page) ? "visible" : "hidden"}>
              <WebsiteInquiriesPage
                active={isWebsitePage(page)}
                newsMode={page === "website-news"}
                adminMode={
                  page === "website-chat"
                    ? "chat"
                    : page === "website-products"
                      ? "products"
                      : undefined
                }
                defaultNewsModel={state.settings}
                senderAccounts={senderAccounts}
                currentEmail={mailbox.account}
                pendingCount={websitePending.count}
                onPendingCount={websitePending.update}
                onChatUnread={websiteChatUnread.update}
              />
            </React.Activity>
          )}
        </React.Suspense>
      </main>
      <UnsavedChanges />
      <UpdatePrompt />
      {operationError && (
        <div className="persistent-error" role="alert">
          <span>{operationError}</span>
          <button
            className="icon-button"
            aria-label="关闭错误"
            onClick={() => setOperationError("")}
          >
            <X size={16} />
          </button>
        </div>
      )}
      {toast && modal !== "approve" && modal !== "send" && (
        <div role="status" className="toast">
          <span>{toast}</span>
          <button
            className="icon-button"
            aria-label="关闭通知"
            onClick={() => setToast("")}
          >
            <X size={15} />
          </button>
        </div>
      )}

      {replyComposer && (
        <React.Suspense fallback={<div role="status">正在打开写邮件…</div>}>
          <MailComposer
            account={replyComposer.account}
            initial={replyComposer}
            timelineContext={
              composerSend
                ? {
                    title: "原发信与客户研究",
                    subject: composerSend.subject,
                    body: composerSend.body,
                    at: composerSend.sentAt || composerSend.submittedAt,
                    research: composerCustomer?.research,
                    template:
                      composerCustomer &&
                      [
                        ...(composerCustomer.archivedDrafts ?? []),
                        ...composerCustomer.drafts,
                      ].find((draft) => draft.version === composerSend.version)
                        ?.origin?.templates?.[0]?.name,
                  }
                : composerReply
                  ? {
                      title: "来信与客户研究",
                      subject: composerReply.message.subject,
                      body:
                        composerReply.message.body ||
                        composerReply.message.snippet,
                      research: composerCustomer?.research,
                    }
                  : undefined
            }
            close={() => setReplyComposer(undefined)}
          />
        </React.Suspense>
      )}

      {modal && (
        <Dialog
          className={
            modal === "lead-discovery"
              ? "lead-dialog"
              : modal === "template-select"
                ? "template-select-modal"
                : modal === "approve" || modal === "send"
                  ? "approval-dialog"
                  : ""
          }
          title={
            modal === "import-file"
              ? "导入客户名单"
              : modal === "import"
                ? "添加客户"
                : modal === "lead-discovery"
                  ? "客户开发（试用）"
                  : modal === "reject"
                    ? "驳回重写"
                    : modal === "template-select"
                      ? "选择开发信模板"
                      : modal === "approve"
                        ? "批准并选择发件账号"
                        : "确认发送"
          }
          close={
            modal === "template-select"
              ? closeTemplateSelection
              : modal === "import"
                ? () => {
                    if (!busy) navigateSafely(() => setModal(null));
                  }
                : () => setModal(null)
          }
        >
          {modal === "template-select" ? (
            <TemplatePicker
              templates={state.emailTemplates ?? []}
              customers={state.customers}
              readyGenerateIds={readyGenerateIds}
              running={generationProgress?.running}
              close={closeTemplateSelection}
              generate={generate}
            />
          ) : modal === "import-file" ? (
            <ImportCustomers
              fixedPath={state.settings.customerImportPath}
              existing={state.customers}
              selectFixed={async () => {
                const result = await api.selectCustomerImportFile();
                setToast(
                  result.imported
                    ? `已导入 ${result.imported} 位新客户，并开始监控此文件`
                    : "已指定客户名单文件，后续保存文件会自动同步",
                );
                return result;
              }}
              submit={async (customers, overwrite) => {
                if (
                  !(await command(
                    { type: "import", customers, overwrite },
                    "客户资料已保存，重复邮箱的资料已合并保留",
                  ))
                )
                  throw new Error("导入失败，请修正后重试");
              }}
              close={() => setModal(null)}
            />
          ) : modal === "lead-discovery" ? (
            <LeadDiscovery
              job={leadJob}
              onImport={async (customers) => {
                const ok = await command(
                  { type: "import", customers },
                  "已导入客户开发结果",
                );
                if (!ok) throw new Error("导入失败，请检查所选资料后重试");
                setDismissedLead(leadJob?.jobId);
                setModal(null);
              }}
              close={() => setModal(null)}
            />
          ) : modal === "import" ? (
            <CustomerForm
              busy={busy}
              save={(customer) => {
                return command(
                  { type: "import", customers: [customer] },
                  "客户已添加",
                );
              }}
              close={() => setModal(null)}
            />
          ) : modal === "reject" ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const feedback = String(
                  new FormData(e.currentTarget).get("feedback"),
                );
                if (
                  !selected.size ||
                  [...selected].some((id) => writingIds.has(id))
                )
                  return;
                const ids = [...selected];
                command(
                  { type: "reject", ids, feedback },
                  "已加入重写队列",
                ).then((ok) => {
                  if (!ok) return;
                  setModal(null);
                  requestGenerate(ids);
                });
              }}
            >
              <label>
                重写意见
                <textarea
                  autoFocus
                  name="feedback"
                  required
                  rows={5}
                  placeholder="例如：缩短开头，重点介绍模块化产品。"
                />
              </label>
              <div className="dialog-footer">
                <button
                  type="button"
                  className="button"
                  onClick={() => setModal(null)}
                >
                  取消
                </button>
                <button
                  className="button primary"
                  disabled={
                    busy || [...selected].some((id) => writingIds.has(id))
                  }
                >
                  驳回
                </button>
              </div>
            </form>
          ) : (
            <ApprovalPanel
              state={state}
              mode={modal}
              ids={modal === "approve" ? approveIds : sendIds}
              senders={senderAccounts}
              preferredSender={queueSenderId}
              writing={writingIds}
              busy={busy}
              error={operationError}
              rememberSender={setQueueSenderId}
              close={() => setModal(null)}
              submit={(value) =>
                command(value, `已将 ${value.ids.length} 封邮件加入发送中心`)
              }
            />
          )}
        </Dialog>
      )}
      {customerEdit && (
        <Dialog
          title="编辑客户资料"
          close={() => {
            if (!busy) navigateSafely(() => setCustomerEdit(undefined));
          }}
          className="customer-edit-dialog"
        >
          <CustomerForm
            customer={customerEdit}
            busy={busy}
            close={() => setCustomerEdit(undefined)}
            save={(customer) => {
              const current = state.customers.find(
                (c) => c.id === customerEdit.id,
              );
              const expected = customerRevision(customerEdit);
              if (!current || customerRevision(current) !== expected) {
                setOperationError("客户资料已经变化，请关闭后重新编辑");
                return Promise.resolve(false);
              }
              return command(
                {
                  type: "customer-edit",
                  id: customerEdit.id,
                  customer,
                  expected,
                },
                "客户资料已更新",
              );
            }}
          />
        </Dialog>
      )}
      {deletion && (
        <DeleteCustomers
          selection={deletion}
          customers={all}
          command={command}
          busy={busy}
          close={() => setDeletion(undefined)}
          onDone={(ids) => {
            setSelected(
              (list) => new Set([...list].filter((id) => !ids.has(id))),
            );
            if (active && ids.has(active.id)) {
              setActiveId(undefined);
              setEditorDirty(false);
            }
          }}
        />
      )}
    </div>
  );
}
