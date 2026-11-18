import "./style.css";
import {
  ArrowDownToLine,
  ArrowUpRight,
  Ban,
  Building2,
  Check,
  CheckCheck,
  ChevronRight,
  Clock3,
  Globe2,
  FileText,
  Inbox,
  Loader2,
  Mail,
  PanelLeftClose,
  Package,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  X,
  XCircle,
} from "lucide-react";
import React, { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  companyForSender,
  latest,
  type AppState,
  type Command,
  type Customer,
  type CustomerInput,
  type SenderAccount,
} from "../shared/domain";
import { draftDurationLabel, draftTimeLabel } from "../shared/draft-timing";
import { displayError } from "../shared/error-text";
import type { InboxMessage } from "../shared/gmail";
import { api, isDesktop } from "./bridge";
import { CustomerEditForm, ImportCustomers } from "./CustomerForms";
import { LeadDiscovery, useLeadJob } from "./LeadDiscovery";
import { LeadProgressBar } from "./LeadProgress";
import { Select } from "./Select";
import { CustomerProfile } from "./CustomerProfile";
import { CustomerWorkflowPanel } from "./CustomerWorkflow";
import { Dialog } from "./Dialog";
import { ErrorBoundary } from "./ErrorBoundary";
import {
  GenerationProgressPanel,
  useGenerationProgress,
} from "./GenerationProgress";
import { GmailInbox, useMailbox } from "./Gmail";
import { LinkifiedText } from "./LinkifiedText";
import { PaneDivider } from "./ListPreferences";
import { useCustomerWindow } from "./useCustomerWindow";
import { ResearchReport } from "./ResearchReport";
import { pickCustomerListColumns } from "../shared/customer-fields";

import {
  UnsavedChanges,
  navigateSafely,
  useDirtyForm,
  finishFormSave,
} from "./UnsavedChanges";
import "./settings.css";
import "./ui-consistency.css";
const CompanyForm = React.lazy(() =>
  import("./SettingsPage").then((m) => ({ default: m.CompanyForm })),
);
const MailComposer = React.lazy(() => import("./MailComposer").then((m) => ({ default: m.MailComposer })));
const EmailTemplatesPage = React.lazy(() =>
  import("./EmailTemplatesPage").then((m) => ({
    default: m.EmailTemplatesPage,
  })),
);
const SettingsForm = React.lazy(() =>
  import("./SettingsPage").then((m) => ({ default: m.SettingsForm })),
);
const MailEditor = React.lazy(() =>
  import("./ReviewPanels").then((m) => ({ default: m.MailEditor })),
);
const QueueSummary = React.lazy(() =>
  import("./ReviewPanels").then((m) => ({ default: m.QueueSummary })),
);
const ProductCatalogPage = React.lazy(() =>
  import("./ProductCatalogPage").then((m) => ({
    default: m.ProductCatalogPage,
  })),
);
const statusNames: Record<string, string> = {
  new: "待研究",
  review: "待审批",
  approved: "已批准",
  queued: "排队中",
  sending: "发送中",
  sent: "已发送",
  failed: "失败",
  uncertain: "待核查",
};
/** Mails in flight must not lose their record to an edit or delete. */
const inFlight = (status: string) =>
  status === "queued" || status === "sending";
function messageEmail(from: string) {
  return (from.match(/[<\\s]([^<>\\s]+@[^<>\\s>]+)[>\\s]?$/)?.[1] ?? from)
    .trim()
    .toLowerCase();
}
/** Each always-open pane remembers its own last opened customer. */
const PAGE_FOCUS: Record<string, string> = {
  customers: "intelmail.customerFocus",
  review: "intelmail.reviewFocus",
};
const focusKey = (page: string) =>
  PAGE_FOCUS[page] ?? "intelmail.customerFocus";
/** The permanent detail pane only splits the screen when there is room for it. */
function useWindowWidth() {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return width;
}
/** The send center shows where each mail stands in time, not just its status. */
function queueTimeLabel(customer: Customer) {
  if (customer.status === "sent" && customer.sentAt)
    return draftTimeLabel(customer.sentAt);
  if (customer.status === "sending") return "正在发送";
  if (customer.status === "queued") return "等待发送";
  if (customer.status === "failed") return customer.error || "发送失败";
  if (customer.status === "uncertain") return "结果待核查";
  return "";
}
const nav = [
  { id: "customers", icon: Users, label: "客户" },
  { id: "review", icon: ShieldCheck, label: "审批中心" },
  { id: "queue", icon: Send, label: "发送中心" },
  { id: "inbox", icon: Inbox, label: "邮箱" },
];
const emptyCustomers: Customer[] = [];
function App() {
  const mailbox = useMailbox();
  const mailboxUnread = mailbox.messages.filter((mail) => mail.unread).length;
  const [state, setState] = useState<AppState>();
  const [senderAccounts, setSenderAccounts] = useState<SenderAccount[]>([]);
  const [queueSenderId, setQueueSenderId] = useState("");
  const queueSenderMailboxRef = useRef("");
  const [queueSenderFilter, setQueueSenderFilter] = useState("all");
  const customerColumns = useMemo(
    () => pickCustomerListColumns(state?.customers ?? []),
    [state?.customers],
  );
  const [page, setPage] = useState("customers");
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query).toLowerCase();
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
    | null
  >(null);
  const [toast, setToast] = useState("");
  const [operationError, setOperationError] = useState("");
  const [customerEdit, setCustomerEdit] = useState(false);
  const [customerDelete, setCustomerDelete] = useState<string[]>();
  const [draftDelete, setDraftDelete] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const busyCount = useRef(0);
  const [requestGenerating, setGenerating] = useState(false);
  const generationProgress = useGenerationProgress();
  const leadJob = useLeadJob();
  const generating = requestGenerating || !!generationProgress?.running;
  const [tab, setTab] = useState("mail");
  /** Set when a generation task asks to open one customer across a page change. */
  const locateTarget = useRef<string | undefined>(undefined);
  const [editorDirty, setEditorDirty] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const windowWidth = useWindowWidth();
  useEffect(() => {
    const width = Number(localStorage.getItem("intelmail.detailWidth"));
    if (width >= 32 && width <= 64)
      document.documentElement.style.setProperty("--detail-width", `${width}%`);
    const keyboard = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === "f") {
        const field = document.querySelector<HTMLInputElement>(
          'input[aria-label="搜索客户"]',
        );
        if (field) {
          e.preventDefault();
          field.focus();
          field.select();
        }
      }
      if (e.key.toLowerCase() === "s") {
        const form =
          (document.activeElement as HTMLElement)?.closest("form") ??
          document.querySelector<HTMLFormElement>("main form");
        if (form) {
          e.preventDefault();
          form.requestSubmit();
        }
      }
    };
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  }, []);
  // The detail pane header follows the list toolbar height, including wrapped rows.
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const element = toolbarRef.current;
    if (!element) return;
    const apply = () =>
      document.documentElement.style.setProperty(
        "--list-toolbar-h",
        `${element.offsetHeight}px`,
      );
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(element);
    return () => observer.disconnect();
  }, [page, windowWidth]);
  const [replyComposer, setReplyComposer] =
    useState<import("../shared/outgoing").MailDraft>();
  useEffect(
    () =>
      api.onMailboxOpen(() => {
        navigateSafely(() => {
          setEditorDirty(false);
          setPage("inbox");
          setActiveId(undefined);
        });
      }),
    [editorDirty],
  );
  const refresh = () => api.getState().then(setState);
  /** A customer holding a draft is reviewed in the approval center, not the list. */
  const reviewable = (id: string) => {
    const customer = state?.customers.find((c) => c.id === id);
    if (!customer || !latest(customer)) return false;
    return ["review", "approved"].includes(customer.status);
  };
  // Opening a customer should lead with the outreach draft, not their raw profile.
  const tabFor = (_id: string) => "mail";
  useEffect(() => {
    refresh().catch((e) => setToast(e.message));
    const off = api.onChange(() => {
      refresh().catch((e) => setToast(e.message));
    });
    return off;
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 4500);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    setSelected(new Set());
    // A located customer wins over the remembered one when the page changes.
    const located = locateTarget.current;
    locateTarget.current = undefined;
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
  async function run(work: () => Promise<unknown>, message?: string) {
    busyCount.current++;
    setBusy(true);
    setOperationError("");
    try {
      await work();
      await refresh();
      if (message) setToast(message);
      return true;
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      setOperationError(
        error.replace(
          /^Error invoking remote method '[^']+': (?:Error: )?/,
          "",
        ),
      );
      return false;
    } finally {
      busyCount.current--;
      setBusy(busyCount.current > 0);
    }
  }
  async function command(c: Command, message?: string) {
    return run(() => api.command(c), message);
  }
  /** Approval also parks the mail in the send center when it can be sent. */
  async function approve(ids: string[], senderAccountId: string) {
    if (
      !(await run(() =>
        api.command({ type: "approve", ids, senderAccountId }),
      ))
    )
      return false;
    const next = await api.getState();
    const queued = next.customers.filter(
      (c) => ids.includes(c.id) && c.status === "queued",
    ).length;
    setToast(
      queued === ids.length
        ? `已批准 ${ids.length} 封，已进入发送中心`
        : queued
          ? `已批准 ${ids.length} 封，${queued} 封已进入发送中心`
          : "已批准；配置发件邮箱后才能在发送中心排队",
    );
    return true;
  }
  useEffect(() => {
    let live = true;
    void api
      .getSenderAccounts()
      .then((accounts) => {
        if (!live) return;
        setSenderAccounts(accounts);
        const mailboxAccount = (mailbox.account ?? "").toLowerCase();
        const active =
          accounts.find((account) => account.active) ||
          accounts.find(
            (account) => account.email.toLowerCase() === mailboxAccount,
          );
        const mailboxChanged =
          queueSenderMailboxRef.current !== mailboxAccount;
        queueSenderMailboxRef.current = mailboxAccount;
        setQueueSenderId((current) =>
          !mailboxChanged && accounts.some((account) => account.id === current)
            ? current
            : active?.id || accounts[0]?.id || "",
        );
      })
      .catch(() => {
        if (live) setSenderAccounts([]);
      });
    return () => {
      live = false;
    };
  }, [state?.settings, mailbox.account]);
  const generate = (ids: string[]) => {
    setGenerating(true);
    void api
      .generate(ids)
      .then(() => setToast("任务已结束"))
      .catch((e) => setOperationError(displayError(e.message)))
      .finally(() => {
        setGenerating(false);
        void refresh();
      });
  };
  const hasQuery = Boolean(deferredQuery);
  const searchIndex = useMemo(
    () => hasQuery
      ? new Map(
        (state?.customers ?? []).map((c) => [
          c.id,
          `${c.name} ${c.email} ${c.contact} ${c.country} ${c.industry} ${c.senderAccount ?? ""} ${latest(c)?.subject ?? ""} ${c.workflow?.tags.join(" ") ?? ""} ${JSON.stringify(c.sourceRows ?? [])}`.toLowerCase(),
        ]),
      )
      : undefined,
    [hasQuery, state?.customers],
  );
  useEffect(() => {
    setSelected(new Set());
  }, [query, filter, queueSenderFilter]);
  const all = state?.customers ?? emptyCustomers;
  const reviewCount = all.filter((c) => c.status === "review").length;
  const base = useMemo(() => {
    if (page === "review") return all.filter((c) => ["review", "approved"].includes(c.status));
    if (page === "queue") return all.filter((c) =>
      ["queued", "sending", "sent", "failed", "uncertain"].includes(c.status),
    );
    return all;
  }, [all, page]);
  const queueSenders = Array.from(
    new Set(
      [...senderAccounts.map((account) => account.email), ...base.map((c) => c.senderAccount)]
        .filter((email): email is string => !!email)
        .map((email) => email.trim()),
    ),
  ).sort((a, b) => a.localeCompare(b));
  const queueSenderOptions = [
    { value: "all", label: "发件账号" },
    ...queueSenders.map((email) => ({
      value: email.toLowerCase(),
      label: email,
    })),
    ...(base.some((customer) => !customer.senderAccount)
      ? [{ value: "unassigned", label: "未设置发件账号" }]
      : []),
  ];
  const rows = useMemo(() => base.filter(
    (c) =>
      (filter === "all" || c.status === filter) &&
      (page !== "queue" ||
        queueSenderFilter === "all" ||
        (queueSenderFilter === "unassigned"
          ? !c.senderAccount
          : c.senderAccount?.trim().toLowerCase() === queueSenderFilter)) &&
      (!deferredQuery || !!searchIndex?.get(c.id)?.includes(deferredQuery)),
  ), [base, deferredQuery, filter, page, queueSenderFilter, searchIndex]);
  const customerWindow = useCustomerWindow(rows.length, JSON.stringify([page, filter, deferredQuery, queueSenderFilter]));
  const revealCustomer = useRef(customerWindow.reveal);
  revealCustomer.current = customerWindow.reveal;
  useLayoutEffect(() => {
    if (activeId) revealCustomer.current(rows.findIndex((customer) => customer.id === activeId));
    // Reveal explicit selections without pulling the scroll position back on list refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, customerWindow.ready, page]);
  if (!state)
    return (
      <div className="loading">
        <Loader2 className="spin" /> 正在打开工作区
      </div>
    );
  // A remembered customer is valid only on the current page. Never render a
  // stale detail pane when the current list is empty (or the customer was
  // deleted, filtered out, or moved to another status).
  const picked = rows.find((c) => c.id === activeId);
  // The detail pane is permanent on the customer and approval pages when there
  // is room: it keeps the last opened customer and otherwise shows the first row.
  const wide = windowWidth > 1100;
  const permanent = page === "customers" || page === "review";
  const active = permanent ? (picked ?? (wide ? rows[0] : undefined)) : picked;
  const historicalSend =
    active && ["sent", "uncertain"].includes(active.status)
      ? state.sendRecords?.findLast((r) => r.customerId === active.id)
      : undefined;
  // An empty workspace keeps the full width so the list can show its own hints.
  const showDetail = permanent ? wide && base.length > 0 : !!active;
  // The send center drops its secondary columns while a mail is open beside it.
  const queueMeta = page === "queue" && !active;
  // Columns are picked from data the current list actually has, so empty or
  // redundant fields never take space.
  const listColumns = page === "customers" ? customerColumns : [];
  const activeGenerating =
    !!generationProgress?.running &&
    generationProgress.active.some((task) => task.customerId === activeId);
  const activeReplies = active
    ? (state.customerReplies ?? [])
        .filter(
          (r) => r.customerId === active.id && r.account === mailbox.account,
        )
        .map((r) => r.message)
    : [];
  const columnCount = 4 + listColumns.length + (page === "review" || page === "queue" ? 2 : 0) + (queueMeta ? 3 : 0);
  const allSelected = rows.length > 0 && rows.every((customer) => selected.has(customer.id));
  const chosen = selected.size ? all.filter((c) => selected.has(c.id)) : emptyCustomers;
  const approveIds = chosen
    .filter((c) => c.status === "review" && !c.blocked)
    .map((c) => c.id);
  const sendIds = chosen
    .filter((c) => c.status === "approved" && !c.blocked)
    .map((c) => c.id);
  const cancelIds = chosen
    .filter((c) => c.status === "queued")
    .map((c) => c.id);
  // Queued or sending customers can only be removed after their mail is cancelled.
  const deletable = chosen.filter((c) => !inFlight(c.status));
  const deleteTargets = (customerDelete ?? [])
    .map((id) => state.customers.find((c) => c.id === id))
    .filter((c): c is Customer => !!c);
  const draftDeleteTargets = (draftDelete ?? [])
    .map((id) => state.customers.find((c) => c.id === id))
    .filter((c): c is Customer => !!c);
  const title =
    page === "templates"
      ? "邮件模板"
      : page === "company"
        ? "公司资料"
        : page === "products"
          ? "产品目录"
          : page === "settings"
            ? "设置"
            : (nav.find((n) => n.id === page)?.label ?? "工作区");
  const switchPage = (p: string) =>
    navigateSafely(() => {
      setEditorDirty(false);
      setPage(p);
      setActiveId(undefined);
    });
  const toggle = (id: string) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const pick = (c: Customer) =>
    navigateSafely(() => {
      setEditorDirty(false);
      setActiveId(c.id);
      localStorage.setItem(focusKey(page), c.id);
      setTab("mail");
    });
  return (
    <div
      className={`app ${collapsed ? "compact" : ""} ${isDesktop ? "desktop-shell" : ""}`}
    >
      <aside className="sidebar">
        <button
          className="brand"
          onClick={() => switchPage("review")}
          aria-label="IntelMail 首页"
        >
          <span className="brand-mark">
            <Mail size={20} />
          </span>
          <span>
            Intel<span className="brand-light">Mail</span>
          </span>
        </button>
        <nav>
          {nav.map((n) => (
            <button
              key={n.id}
              className={page === n.id ? "nav-item active" : "nav-item"}
              aria-label={n.label}
              title={
                n.id === "inbox"
                  ? `最近邮件中 ${mailboxUnread} 封未读`
                  : n.label
              }
              onClick={() => switchPage(n.id)}
            >
              <n.icon size={18} />
              <span>{n.label}</span>
              {n.id === "review" && reviewCount > 0 && <b>{reviewCount}</b>}
              {n.id === "inbox" && mailboxUnread > 0 && (
                <b className="unread-count" aria-hidden="true">
                  {mailboxUnread}
                </b>
              )}
            </button>
          ))}
        </nav>
        <div className="nav-separator" />
        <button
          className={`nav-item ${page === "company" ? "active" : ""}`}
          onClick={() => switchPage("company")}
        >
          <Building2 size={18} />
          <span>公司资料</span>
        </button>
        <button
          className={`nav-item ${page === "products" ? "active" : ""}`}
          onClick={() => switchPage("products")}
        >
          <Package size={18} />
          <span>产品目录</span>
        </button>
        <button
          className={`nav-item ${page === "templates" ? "active" : ""}`}
          onClick={() => switchPage("templates")}
        >
          <FileText size={18} />
          <span>邮件模板</span>
        </button>
        <div className="sidebar-bottom">
          <button
            className={`nav-item ${page === "settings" ? "active" : ""}`}
            onClick={() => switchPage("settings")}
          >
            <Settings2 size={18} />
            <span>设置</span>
          </button>
          <div className="profile">
            <span
              className={`profile-name ${mailbox.account ? "connected" : ""}`}
              title={
                mailbox.account
                  ? mailbox.syncing
                    ? `${mailbox.account} · 正在同步`
                    : mailbox.lastSyncedAt
                      ? `${mailbox.account} · 已同步 ${new Date(mailbox.lastSyncedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`
                      : mailbox.account
                  : state.company.name || "本地工作区"
              }
            >
              {mailbox.account ? (
                <>
                  <i
                    aria-hidden="true"
                    className={mailbox.syncing ? "syncing" : ""}
                  />
                  {mailbox.account}
                </>
              ) : (
                state.company.name || "本地工作区"
              )}
            </span>
            <button
              className="icon-button"
              aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
              onClick={() => setCollapsed(!collapsed)}
            >
              <PanelLeftClose size={16} />
            </button>
          </div>
        </div>
      </aside>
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
                    <button
                      className="button"
                      onClick={() =>
                        command({ type: "pause", paused: !state.queuePaused })
                      }
                    >
                      {state.queuePaused ? (
                        <Play size={15} />
                      ) : (
                        <Pause size={15} />
                      )}{" "}
                      {state.queuePaused ? "恢复队列" : "暂停队列"}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="button is-disabled"
                        aria-disabled="true"
                        title="客户开发功能正在开发中"
                        onClick={() =>
                          setToast("客户开发功能正在开发中，敬请期待")
                        }
                      >
                        <Sparkles size={15} />
                        客户开发
                      </button>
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
                  onLocate={(id) => {
                    if (editorDirty && !window.confirm("放弃未保存的修改？"))
                      return false;
                    setEditorDirty(false);
                    // A finished draft opens in the approval center so it can be
                    // read, edited and sent back with feedback right away.
                    locateTarget.current = id;
                    setPage(reviewable(id) ? "review" : "customers");
                    setFilter("all");
                    setQuery("");
                    setActiveId(id);
                    localStorage.setItem(
                      focusKey(tabFor(id) === "mail" ? "review" : "customers"),
                      id,
                    );
                    setTab(tabFor(id));
                  }}
                />
              )}
              {false && leadJob && (
                <LeadProgressBar
                  job={leadJob!}
                  onOpen={() => setModal("lead-discovery")}
                  onStop={() => void api.cancelLeadDiscovery()}
                />
              )}
              <div className="content-workspace">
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
                          page === "queue" ? "搜索客户、主题或邮箱…" : "搜索客户…"
                        }
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="table-scroll" ref={customerWindow.ref} onScroll={customerWindow.onScroll}>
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
                                    rows.some((c) => selected.has(c.id)) &&
                                    !allSelected;
                              }}
                              checked={allSelected}
                              disabled={query.toLowerCase() !== deferredQuery}
                              onChange={(e) =>
                                setSelected(
                                  e.target.checked ? new Set(rows.map((c) => c.id)) : new Set(),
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
                              <th className="meta-col">发送时间</th>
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
                            <td colSpan={columnCount} style={{ height: customerWindow.before }} />
                          </tr>
                        )}
                        {rows.slice(customerWindow.start, customerWindow.end).map((c, offset) => {
                          const index = customerWindow.start + offset;
                          return (
                          <tr
                            key={c.id}
                            className={active?.id === c.id ? "active-row" : ""}
                            tabIndex={0}
                            data-customer-index={index}
                            aria-rowindex={index + 2}
                            aria-selected={active?.id === c.id}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && e.target === e.currentTarget) pick(c);
                              let next = -1;
                              if (e.key === "ArrowDown") next = index + 1;
                              if (e.key === "ArrowUp") next = index - 1;
                              if (e.key === "Tab" && !e.shiftKey && e.target !== e.currentTarget && index + 1 === customerWindow.end)
                                next = index + 1;
                              if (e.key === "Tab" && e.shiftKey && e.target === e.currentTarget && index === customerWindow.start)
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
                                    {c.email &&
                                      c.sentAt &&
                                      state.customerReplies?.some(
                                        (reply) =>
                                          reply.customerId === c.id &&
                                          reply.account === mailbox.account,
                                      ) && (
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
                                  <span title={c.senderAccount || "未设置"}>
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
                                  <span>
                                    {draftDurationLabel(latest(c)?.durationMs)}
                                  </span>
                                </td>
                              </>
                            )}
                            {queueMeta && (
                              <>
                                <td className="meta-cell">
                                  <span>{c.email}</span>
                                </td>
                                <td className="meta-cell">
                                  <span title={displayError(c.error)}>
                                    {queueTimeLabel(c)}
                                  </span>
                                </td>
                                <td className="meta-cell">
                                  <span>
                                    {draftDurationLabel(latest(c)?.durationMs)}
                                  </span>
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
                            <td colSpan={columnCount} style={{ height: customerWindow.after }} />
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
                          <button
                            className="button"
                            onClick={() => setModal("import")}
                          >
                            <Plus size={15} />
                            添加客户
                          </button>
                        )}
                        {!all.length && page !== "queue" && (
                          <button
                            className="text-button"
                            onClick={() =>
                              command({ type: "demo" }, "已载入示例数据")
                            }
                          >
                            查看示例
                          </button>
                        )}
                      </div>
                    )}
                  </div>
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
                                disabled={busy}
                                onClick={() => setModal("approve")}
                              >
                                <CheckCheck size={15} />
                                批准 {approveIds.length}
                              </button>
                            )}
                            {sendIds.length > 0 && (
                              <button
                                disabled={busy}
                                onClick={() => setModal("send")}
                              >
                                <Send size={14} />
                                发送 {sendIds.length}
                              </button>
                            )}
                            <button
                              disabled={busy}
                              onClick={() =>
                                generate(
                                  chosen
                                    .filter(
                                      (c) =>
                                        ![
                                          "queued",
                                          "sending",
                                          "sent",
                                          "uncertain",
                                        ].includes(c.status),
                                    )
                                    .map((c) => c.id),
                                )
                              }
                            >
                              <Sparkles size={14} />
                              研究与写信
                            </button>
                            {page === "review" ? (
                              <button
                                className="selection-delete"
                                disabled={busy}
                                title="仅删除开发信，保留客户资料"
                                onClick={() =>
                                  setDraftDelete(chosen.map((c) => c.id))
                                }
                              >
                                <Trash2 size={14} />
                                删除开发信 {chosen.length}
                              </button>
                            ) : (
                              <button
                                className="selection-delete"
                                disabled={busy || !deletable.length}
                                title={
                                  deletable.length < chosen.length
                                    ? "排队或发送中的客户不能删除，请先取消发送"
                                    : "批量删除客户"
                                }
                                onClick={() =>
                                  setCustomerDelete(deletable.map((c) => c.id))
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
                      <QueueSummary paused={state.queuePaused} />
                    ) : (
                      state.demo && <span>示例数据 · 不会发送邮件</span>
                    )}
                  </footer>
                </section>
                {active ? (
                  <React.Fragment key={active.id}>
                    <PaneDivider />
                    <section className="detail-pane">
                      <div className="detail-top">
                        <span>客户详情</span>
                        <button
                          className="icon-button"
                          aria-label="编辑客户资料"
                          title={
                            inFlight(active.status)
                              ? "排队或发送中，暂时不能编辑"
                              : "编辑客户资料"
                          }
                          disabled={inFlight(active.status)}
                          onClick={() => setCustomerEdit(true)}
                        >
                          <Pencil size={15} />
                        </button>
                        <button
                          className="icon-button"
                          aria-label={
                            page === "review" ? "删除开发信" : "删除客户"
                          }
                          title={
                            page === "review"
                              ? "删除开发信，保留客户资料"
                              : inFlight(active.status)
                                ? "排队或发送中，先取消再删除"
                                : "删除客户"
                          }
                          disabled={
                            busy || (page !== "review" && inFlight(active.status))
                          }
                          onClick={() =>
                            page === "review"
                              ? setDraftDelete([active.id])
                              : setCustomerDelete([active.id])
                          }
                        >
                          <Trash2 size={15} />
                        </button>
                        {!(permanent && wide) && (
                          <button
                            className="icon-button"
                            aria-label="关闭预览"
                            onClick={() => setActiveId(undefined)}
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
                        <button
                          className={tab === "profile" ? "selected" : ""}
                          onClick={() =>
                            navigateSafely(() => {
                              setEditorDirty(false);
                              setTab("profile");
                            })
                          }
                        >
                          <Building2 size={14} />
                          客户资料
                        </button>
                        <button
                          className={tab === "mail" ? "selected" : ""}
                          onClick={() =>
                            navigateSafely(() => {
                              setEditorDirty(false);
                              setTab("mail");
                            })
                          }
                        >
                          <Mail size={14} />
                          邮件
                        </button>
                        <button
                          className={tab === "replies" ? "selected" : ""}
                          onClick={() =>
                            navigateSafely(() => {
                              setEditorDirty(false);
                              setTab("replies");
                            })
                          }
                        >
                          <Mail size={14} />
                          客户回复
                          {!!activeReplies.length && (
                            <span className="reply-badge">
                              {activeReplies.length}
                            </span>
                          )}
                        </button>
                        <button
                          className={tab === "research" ? "selected" : ""}
                          onClick={() =>
                            navigateSafely(() => {
                              setEditorDirty(false);
                              setTab("research");
                            })
                          }
                        >
                          <Globe2 size={14} />
                          客户研究
                          {!!active.sources.length && (
                            <span>{active.sources.length}</span>
                          )}
                        </button>
                        <button
                          className={tab === "history" ? "selected" : ""}
                          onClick={() =>
                            navigateSafely(() => {
                              setEditorDirty(false);
                              setTab("history");
                            })
                          }
                        >
                          <Clock3 size={14} />
                          版本
                          {!!active.drafts.length && (
                            <span>{active.drafts.length}</span>
                          )}
                        </button>
                      </div>
                      <div className="detail-scroll">
                        {active.error &&
                          (tab === "mail" || tab === "research") && (
                            <div className="warning">
                              {displayError(active.error)}
                            </div>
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
                        {active.blocked && (
                          <div className="warning">此客户已禁止联系</div>
                        )}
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
                                  (latest(active)?.approvedVersion ===
                                  latest(active)?.version
                                    ? latest(active)?.approvedCompany
                                    : undefined) ??
                                  latest(active)?.company ??
                                  companyForSender(
                                    state,
                                    historicalSend?.from ??
                                      (mailbox.account || state.settings.smtpUser),
                                  ))
                            }
                            senderEmail={
                              historicalSend?.from ??
                              (state.settings.mailTransport === "codex-gmail" ||
                              state.settings.mailTransport === "google-api"
                                ? mailbox.account || ""
                                : state.settings.smtpUser)
                            }
                            busy={busy}
                            onDirty={setEditorDirty}
                            save={(subject, body) =>
                              command(
                                { type: "edit", id: active.id, subject, body },
                                "已保存，需重新审批",
                              )
                            }
                          />
                        ) : tab === "replies" ? (
                          <CustomerReplies
                            messages={activeReplies}
                            account={mailbox.account || ""}
                            sent={!!active.sentAt}
                            notify={(message) => setToast(message)}
                            onReply={async (message) => {
                              try {
                                const draft = await api.mailDraftAction({
                                  type: "reply",
                                  account: mailbox.account || "",
                                  messageId: message.id,
                                });
                                setReplyComposer(draft);
                              } catch (e) {
                                setToast(
                                  e instanceof Error ? e.message : String(e),
                                );
                              }
                            }}
                          />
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
                                  {activeGenerating
                                    ? "正在分析这位客户"
                                    : "还没有客户研究"}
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
                                    {new URL(s.url).hostname} ·{" "}
                                    {new Date(s.fetchedAt).toLocaleDateString()}
                                  </small>
                                </div>
                                <ArrowUpRight size={15} />
                              </a>
                            ))}
                          </div>
                        ) : (
                          <div className="history">
                            {!active.drafts.length && (
                              <div className="detail-empty-state">
                                <Clock3 size={26} />
                                <h3>暂无邮件版本</h3>
                                <p>生成或修改邮件后，版本记录会显示在这里。</p>
                              </div>
                            )}
                            {[...active.drafts].reverse().map((d) => (
                              <div key={d.version}>
                                <span className="version-dot" />
                                <strong>版本 {d.version}</strong>
                                <small>
                                  {draftTimeLabel(d.createdAt)}
                                  {d.durationMs !== undefined &&
                                    ` · 用时 ${draftDurationLabel(d.durationMs)}`}
                                </small>
                                <p>{d.subject}</p>
                                {d.feedback && (
                                  <p className="feedback">{d.feedback}</p>
                                )}
                                {d.approvedVersion === d.version && (
                                  <span className="status approved">
                                    已批准
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                      {tab !== "history" && (
                        <div className="detail-actions">
                          <div>
                            {["review", "approved", "failed", "new"].includes(
                              active.status,
                            ) && (
                              <>
                                {tab === "mail" && latest(active) && (
                                  <button
                                    className="button"
                                    disabled={busy || editorDirty}
                                    onClick={() => {
                                      setSelected(new Set([active.id]));
                                      setModal("reject");
                                    }}
                                  >
                                    驳回重写
                                  </button>
                                )}
                                {tab === "profile" || tab === "research" ? (
                                  <button
                                    className="button primary"
                                    disabled={
                                      busy ||
                                      generating ||
                                      editorDirty ||
                                      active.blocked
                                    }
                                    onClick={() => generate([active.id])}
                                  >
                                    <Sparkles size={15} />
                                    {active.research
                                      ? "重新研究与写信"
                                      : "研究与写信"}
                                  </button>
                                ) : active.status === "approved" ? (
                                  <button
                                    className="button primary"
                                    disabled={
                                      busy || editorDirty || active.blocked
                                    }
                                    onClick={() => {
                                      setSelected(new Set([active.id]));
                                      setModal("send");
                                    }}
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
                                      active.status === "failed"
                                    }
                                    onClick={() => {
                                      setSelected(new Set([active.id]));
                                      setModal("approve");
                                    }}
                                  >
                                    <Check size={16} />
                                    批准
                                  </button>
                                ) : (
                                  <button
                                    className="button primary"
                                    disabled={busy}
                                    onClick={() => generate([active.id])}
                                  >
                                    <Sparkles size={15} />
                                    研究与写信
                                  </button>
                                )}
                              </>
                            )}
                            {active.status === "queued" && (
                              <button
                                className="button"
                                onClick={() =>
                                  command(
                                    { type: "cancel", ids: [active.id] },
                                    "已取消排队",
                                  )
                                }
                              >
                                取消排队
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </section>
                  </React.Fragment>
                ) : page === "customers" && showDetail ? (
                  <section className="detail-pane detail-placeholder">
                    <span>还没有客户，先导入名单或添加一个客户</span>
                  </section>
                ) : null}
              </div>
            </>
          ) : page === "templates" ? (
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
                if (window.confirm("清除示例客户并进入真实工作区？"))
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
            <GmailInbox />
          )}
        </React.Suspense>
      </main>
      <UnsavedChanges />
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
      {toast && (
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
          close={() => setReplyComposer(undefined)}
        />
        </React.Suspense>
      )}

      {modal && (
        <Dialog
          className={modal === "lead-discovery" ? "lead-dialog" : ""}
          title={
            modal === "import-file"
              ? "导入客户名单"
              : modal === "import"
                ? "添加客户"
                : modal === "lead-discovery"
                  ? "客户开发"
                  : modal === "reject"
                    ? "驳回重写"
                    : modal === "approve"
                      ? "批准并选择发件账号"
                      : "确认发送"
          }
          close={() => setModal(null)}
        >
          {modal === "import-file" ? (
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
                if (ok) setModal(null);
              }}
              close={() => setModal(null)}
            />
          ) : modal === "import" ? (
            <CustomerForm
              submit={async (customer) => {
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
                if (!selected.size) return;
                const ids = [...selected];
                command(
                  { type: "reject", ids, feedback },
                  "已加入重写队列",
                ).then((ok) => {
                  if (!ok) return;
                  setModal(null);
                  generate(ids);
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
                <button className="button primary" disabled={busy}>
                  驳回
                </button>
              </div>
            </form>
          ) : (
            <div>
              <p className="confirm-copy">
                {modal === "approve" ? approveIds.length : sendIds.length} 封邮件
                {modal === "approve" ? "批准后进入发送队列" : "加入发送队列"}
              </p>
              {senderAccounts.length ? (
                <label className="send-account-select">
                  发件账号
                  <Select
                    ariaLabel="队列发件账号"
                    value={queueSenderId}
                    disabled={busy}
                    onChange={setQueueSenderId}
                    options={senderAccounts.map((account) => ({
                      value: account.id,
                      label: account.label,
                    }))}
                  />
                </label>
              ) : (
                <p className="warning" role="alert">
                  没有可发送的已保存账号，请先在设置中完成邮箱配置。
                </p>
              )}
              <p className="muted">
                账号会随每封邮件保存；即使随后切换收件箱，定时发送仍会使用这里选择的账号。
              </p>
              <p className="muted">
                {state.queuePaused
                  ? "队列已暂停，需在发送中心恢复。"
                  : `间隔 ${state.settings.intervalSeconds} 秒 · 每日最多 ${state.settings.dailyLimit} 封`}
              </p>
              <div className="dialog-footer">
                <button className="button" onClick={() => setModal(null)}>
                  取消
                </button>
                <button
                  className="button primary"
                  disabled={
                    busy ||
                    !queueSenderId ||
                    !(modal === "approve" ? approveIds.length : sendIds.length)
                  }
                  onClick={() => {
                    const ids = modal === "approve" ? approveIds : sendIds;
                    if (modal === "approve") {
                      void approve(ids, queueSenderId).then((ok) => {
                        if (ok) setModal(null);
                      });
                      return;
                    }
                    void command(
                      { type: "queue", ids, senderAccountId: queueSenderId },
                      "已加入队列",
                    ).then((ok) => {
                      if (ok) setModal(null);
                    });
                  }}
                >
                  {modal === "approve" ? <Check size={15} /> : <Send size={15} />}
                  {modal === "approve" ? "批准并排队" : "确认加入"}
                </button>
              </div>
            </div>
          )}
        </Dialog>
      )}
      {customerEdit && active && (
        <Dialog
          title="编辑客户资料"
          close={() => setCustomerEdit(false)}
          className="customer-edit-dialog"
        >
          <CustomerEditForm
            customer={active}
            busy={busy}
            close={() => setCustomerEdit(false)}
            save={async (customer) => {
              const success = await command(
                { type: "customer-edit", id: active.id, customer },
                "客户资料已更新",
              );
              if (success) setCustomerEdit(false);
              return success;
            }}
          />
        </Dialog>
      )}
      {!!draftDelete?.length && (
        <Dialog
          title={
            draftDeleteTargets.length > 1
              ? `删除 ${draftDeleteTargets.length} 封开发信`
              : "删除开发信"
          }
          close={() => setDraftDelete(undefined)}
          className="mail-delete-dialog"
        >
          <p className="confirm-copy">
            仅删除当前开发信及其本地草稿版本，客户资料和研究记录会保留在客户中心。
          </p>
          <p className="delete-subject">
            {draftDeleteTargets.length > 1
              ? `${draftDeleteTargets
                  .slice(0, 3)
                  .map((c) => c.name || c.email || "未命名客户")
                  .join("、")}${
                  draftDeleteTargets.length > 3 ? " 等" : ""
                } · 共 ${draftDeleteTargets.length} 封`
              : draftDeleteTargets[0]?.name ||
                draftDeleteTargets[0]?.email ||
                "未命名客户"}
          </p>
          <div className="dialog-footer">
            <button
              type="button"
              className="button"
              onClick={() => setDraftDelete(undefined)}
            >
              取消
            </button>
            <button
              type="button"
              className="button danger"
              disabled={busy}
              onClick={() => {
                const ids = draftDeleteTargets.map((c) => c.id);
                void command(
                  { type: "draft-delete", ids },
                  ids.length > 1
                    ? `已删除 ${ids.length} 封开发信`
                    : "开发信已删除",
                ).then((ok) => {
                  if (!ok) return;
                  setDraftDelete(undefined);
                  setSelected((list) => new Set([...list].filter((id) => !ids.includes(id))));
                  if (active && ids.includes(active.id)) setActiveId(undefined);
                });
              }}
            >
              {draftDeleteTargets.length > 1
                ? `删除 ${draftDeleteTargets.length}`
                : "删除"}
            </button>
          </div>
        </Dialog>
      )}
      {!!customerDelete?.length && (
        <Dialog
          title={
            deleteTargets.length > 1
              ? `删除 ${deleteTargets.length} 位客户`
              : "删除客户"
          }
          close={() => setCustomerDelete(undefined)}
          className="mail-delete-dialog"
        >
          <p className="confirm-copy">
            将删除本地保存的客户资料、研究记录和邮件草稿，已发送的邮件不会从邮箱中删除。
          </p>
          <p className="delete-subject">
            {deleteTargets.length > 1
              ? `${deleteTargets
                  .slice(0, 3)
                  .map((c) => c.name || c.email || "未命名客户")
                  .join("、")}${
                  deleteTargets.length > 3 ? " 等" : ""
                } · 共 ${deleteTargets.length} 位`
              : deleteTargets[0]?.name ||
                deleteTargets[0]?.email ||
                "未命名客户"}
          </p>
          <div className="dialog-footer">
            <button
              type="button"
              className="button"
              onClick={() => setCustomerDelete(undefined)}
            >
              取消
            </button>
            <button
              type="button"
              className="button danger"
              disabled={busy}
              onClick={() => {
                const ids = deleteTargets.map((c) => c.id);
                void command(
                  { type: "customer-delete", ids },
                  ids.length > 1 ? `已删除 ${ids.length} 位客户` : "客户已删除",
                ).then((ok) => {
                  if (!ok) return;
                  setCustomerDelete(undefined);
                  setSelected((list) => new Set([...list].filter((id) => !ids.includes(id))));
                  if (active && ids.includes(active.id)) setActiveId(undefined);
                });
              }}
            >
              {deleteTargets.length > 1
                ? `删除 ${deleteTargets.length}`
                : "删除"}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
function CustomerReplies({
  messages,
  account,
  sent = false,
  notify,
  onReply,
}: {
  messages: InboxMessage[];
  account: string;
  sent?: boolean;
  notify: (message: string) => void;
  onReply: (message: InboxMessage) => Promise<void>;
}) {
  const [open, setOpen] = useState<string>();
  const [bodies, setBodies] = useState<Record<string, string>>({});
  const [translations, setTranslations] = useState<
    Record<string, { subject: string; body: string }>
  >({});
  const [loading, setLoading] = useState("");
  const [translating, setTranslating] = useState("");
  async function show(message: InboxMessage) {
    setOpen(open === message.id ? undefined : message.id);
    if (bodies[message.id] || !message.id) return;
    setLoading(message.id);
    try {
      const full = await api.gmailRead(message.id);
      setBodies((previous) => ({
        ...previous,
        [message.id]: full.body || full.snippet,
      }));
    } finally {
      setLoading("");
    }
  }
  return (
    <section className="customer-replies" aria-label="客户回复">
      <div className="customer-replies-heading">
        <strong>客户回复</strong>
        <span>{messages.length} 条</span>
      </div>
      {!messages.length && (
        <div className="customer-replies-empty">
          {sent
            ? "暂未收到这位客户的回复。邮箱同步后，新回复会显示在这里。"
            : "邮件发送后，这里会显示客户的回复。"}
        </div>
      )}
      {messages.map((message) => (
        <article
          className={`customer-reply ${message.unread ? "unread" : ""}`}
          key={message.id}
        >
          <button
            type="button"
            className="customer-reply-toggle"
            onClick={() => void show(message)}
          >
            <span>
              <b>{message.subject || "无主题"}</b>
              <small>
                {new Date(message.date).toLocaleString()} ·{" "}
                {message.unread ? "未读" : "已读"}
              </small>
            </span>
            <ChevronRight
              size={14}
              className={open === message.id ? "reply-open" : ""}
            />
          </button>
          {open === message.id && (
            <div className="customer-reply-body">
              {loading === message.id ? (
                "正在读取回复…"
              ) : (
                <LinkifiedText
                  text={
                    translations[message.id]?.body ||
                    bodies[message.id] ||
                    message.snippet
                  }
                />
              )}
              <button
                type="button"
                className="text-button"
                disabled={!account}
                onClick={() => void onReply(message)}
              >
                继续回复
              </button>
              <button
                type="button"
                className="text-button"
                disabled={translating === message.id}
                onClick={async () => {
                  setTranslating(message.id);
                  try {
                    const result = await api.translateReply(
                      message.subject,
                      bodies[message.id] || message.snippet,
                    );
                    setTranslations((previous) => ({
                      ...previous,
                      [message.id]: result,
                    }));
                  } catch (e) {
                    notify(e instanceof Error ? e.message : String(e));
                  } finally {
                    setTranslating("");
                  }
                }}
              >
                {translating === message.id
                  ? "正在翻译…"
                  : translations[message.id]
                    ? "重新翻译"
                    : "翻译成中文"}
              </button>
            </div>
          )}
        </article>
      ))}
    </section>
  );
}
function CustomerForm({
  submit,
  close,
}: {
  submit: (c: CustomerInput) => Promise<boolean>;
  close: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const { ref } = useDirtyForm();
  return (
    <form
      ref={ref}
      onSubmit={async (e) => {
        e.preventDefault();
        const d = Object.fromEntries(
          new FormData(e.currentTarget),
        ) as unknown as CustomerInput;
        if (saving) return;
        setSaving(true);
        const form = e.currentTarget;
        let success = false;
        try {
          success = await submit(d);
          if (success) close();
        } finally {
          finishFormSave(form, success);
          setSaving(false);
        }
      }}
    >
      <div className="form-grid">
        <label>
          公司名称
          <input name="name" required maxLength={200} />
        </label>
        <label>
          联系人
          <input name="contact" />
        </label>
        <label className="full">
          邮箱
          <input
            name="email"
            required
            type="email"
            placeholder="name@company.com"
          />
        </label>
        <label className="full">
          公司网站
          <input name="website" type="url" placeholder="https://" />
        </label>
        <label>
          国家
          <input name="country" />
        </label>
        <label>
          行业
          <input name="industry" />
        </label>
      </div>
      <div className="dialog-footer">
        <button type="button" className="button" onClick={close}>
          取消
        </button>
        <button className="button primary" disabled={saving}>
          添加客户
        </button>
      </div>
    </form>
  );
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
