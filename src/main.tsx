import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Building2,
  Check,
  CheckCheck,
  ChevronRight,
  CircleHelp,
  Clock3,
  FileText,
  Globe2,
  Inbox,
  LayoutGrid,
  Loader2,
  Mail,
  MoreHorizontal,
  PanelLeftClose,
  Pause,
  Play,
  Plus,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Users,
  X,
  XCircle,
  RefreshCw,
  ExternalLink,
  Ban,
  Pencil,
  Trash2,
  Image as ImageIcon,
} from "lucide-react";
import Papa from "papaparse";
import { api, isDesktop } from "./bridge";
import type { InboxMessage } from "../shared/gmail";
import {
  latest,
  type AppState,
  type Command,
  type Customer,
  type CustomerInput,
  type ImportAnalysis,
  type Company,
  type Settings,
  type UpdateInfo,
} from "../shared/domain";
import {
  countdownText,
  dailyProgress,
  intervalProgress,
  remainingSeconds,
  type MailQueueStatus,
} from "../shared/mail-queue";
import "./style.css";
import { Dialog } from "./Dialog";
import { Select } from "./Select";
import { ModelSettings } from "./ModelAuth";
import { GmailInbox, useMailbox } from "./Gmail";
import { MailAccounts } from "./MailAccounts";
import { CustomerProfile } from "./CustomerProfile";
import { ResearchReport } from "./ResearchReport";
import { displayError } from "../shared/error-text";
import { MailComposer } from "./MailComposer";
import { LinkifiedText } from "./LinkifiedText";
import {
  GenerationProgressPanel,
  useGenerationProgress,
} from "./GenerationProgress";
import {
  inferImportMapping,
  importCustomersFromRows,
  uniqueImportHeaders,
} from "../shared/import-analysis";
import {
  businessCardDataUrl,
  includeBusinessCard,
  businessCardSource,
} from "../shared/business-card";
import { outreachHtml } from "../shared/outreach-html";
import { currentTranslation } from "../shared/draft-translation";
import { pickCustomerListColumns } from "../shared/customer-fields";
import { draftDurationLabel, draftTimeLabel } from "../shared/draft-timing";
import { MailHtml } from "./MailHtml";
import { prepareCardImage } from "./card-image";
import { DraftTranslationView } from "./DraftTranslation";
const statusNames: Record<string, string> = {
  new: "待研究",
  review: "待审批",
  approved: "已批准",
  queued: "排队中",
  sending: "发送中",
  sent: "已发送",
  rejected: "待重写",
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
function App() {
  const mailbox = useMailbox();
  const mailboxUnread = mailbox.messages.filter((mail) => mail.unread).length;
  const [state, setState] = useState<AppState>();
  const [page, setPage] = useState("customers");
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  // The customer pane stays open, so the last customer opened is remembered.
  const [activeId, setActiveId] = useState<string | undefined>(
    () => localStorage.getItem("intelmail.customerFocus") ?? undefined,
  );
  const [modal, setModal] = useState<
    "import" | "import-file" | "reject" | "send" | null
  >(null);
  const [toast, setToast] = useState("");
  const [customerEdit, setCustomerEdit] = useState(false);
  const [customerDelete, setCustomerDelete] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [requestGenerating, setGenerating] = useState(false);
  const generationProgress = useGenerationProgress();
  const generating = requestGenerating || !!generationProgress?.running;
  const [update, setUpdate] = useState<UpdateInfo>({ status: "idle" });
  const [tab, setTab] = useState("mail");
  /** Set when a generation task asks to open one customer across a page change. */
  const locateTarget = useRef<string | undefined>(undefined);
  const [editorDirty, setEditorDirty] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const windowWidth = useWindowWidth();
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
        if (editorDirty && !window.confirm("放弃未保存的修改并查看新邮件？"))
          return;
        setEditorDirty(false);
        setPage("inbox");
        setActiveId(undefined);
      }),
    [editorDirty],
  );
  const refresh = () => api.getState().then(setState);
  /** A customer holding a draft is reviewed in the approval center, not the list. */
  const reviewable = (id: string) => {
    const customer = state?.customers.find((c) => c.id === id);
    if (!customer || !latest(customer)) return false;
    return ["review", "rejected", "approved"].includes(customer.status);
  };
  const tabFor = (id: string) => (reviewable(id) ? "mail" : "research");
  useEffect(() => {
    refresh().catch((e) => setToast(e.message));
    const off = api.onChange(() => {
      refresh().catch((e) => setToast(e.message));
    });
    const offUpdate = api.onUpdate(setUpdate);
    return () => {
      off();
      offUpdate();
    };
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 4500);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    setSelected([]);
    // A located customer wins over the remembered one when the page changes.
    const located = locateTarget.current;
    locateTarget.current = undefined;
    setActiveId(
      located ??
        (PAGE_FOCUS[page]
          ? (localStorage.getItem(PAGE_FOCUS[page]) ?? undefined)
          : undefined),
    );
    setTab(
      located ? tabFor(located) : page === "customers" ? "profile" : "mail",
    );
    setQuery("");
    setFilter("all");
  }, [page]);
  async function run(work: () => Promise<unknown>, message?: string) {
    setBusy(true);
    try {
      await work();
      await refresh();
      if (message) setToast(message);
      return true;
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      setToast(
        error.replace(
          /^Error invoking remote method '[^']+': (?:Error: )?/,
          "",
        ),
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function command(c: Command, message?: string) {
    await run(() => api.command(c), message);
  }
  /** Approval also parks the mail in the send center when it can be sent. */
  async function approve(ids: string[]) {
    if (!(await run(() => api.command({ type: "approve", ids })))) return;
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
  }
  const generate = (ids: string[]) => {
    setGenerating(true);
    run(() => api.generate(ids), "邮件已生成").finally(() =>
      setGenerating(false),
    );
  };
  if (!state)
    return (
      <div className="loading">
        <Loader2 className="spin" /> 正在打开工作区
      </div>
    );
  const all = state.customers;
  const reviewCount = all.filter((c) => c.status === "review").length;
  const senderAccount =
    state.settings.mailTransport === "codex-gmail" ||
    state.settings.mailTransport === "google-api"
      ? mailbox.account || ""
      : state.settings.smtpUser || "";
  const base =
    page === "review"
      ? all.filter((c) => ["review", "approved", "rejected"].includes(c.status))
      : page === "queue"
        ? all.filter(
            (c) =>
              ["queued", "sending", "sent", "failed", "uncertain"].includes(
                c.status,
              ) &&
              !!senderAccount &&
              c.senderAccount === senderAccount,
          )
        : all;
  const rows = base.filter(
    (c) =>
      (filter === "all" || c.status === filter) &&
      `${c.name} ${c.email} ${c.contact} ${c.country} ${c.industry} ${JSON.stringify(c.sourceRows ?? [])}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  // A remembered customer is valid only on the current page. Never render a
  // stale detail pane when the current list is empty (or the customer was
  // deleted, filtered out, or moved to another status).
  const picked = base.find((c) => c.id === activeId);
  // The detail pane is permanent on the customer and approval pages when there
  // is room: it keeps the last opened customer and otherwise shows the first row.
  const wide = windowWidth > 1100;
  const permanent = page === "customers" || page === "review";
  const active = permanent
    ? (picked ?? (wide ? (rows[0] ?? base[0]) : undefined))
    : picked;
  // An empty workspace keeps the full width so the list can show its own hints.
  const showDetail = permanent ? wide && base.length > 0 : !!active;
  // The send center drops its secondary columns while a mail is open beside it.
  const queueMeta = page === "queue" && !active;
  // Columns are picked from data the current list actually has, so empty or
  // redundant fields never take space.
  const listColumns = page === "customers" ? pickCustomerListColumns(rows) : [];
  const activeGenerating =
    !!generationProgress?.running &&
    generationProgress.active.some((task) => task.customerId === activeId);
  const activeReplies =
    active?.email && active.sentAt
      ? mailbox.messages.filter(
          (mail) => messageEmail(mail.from) === active.email.toLowerCase(),
        )
      : [];
  const chosen = all.filter((c) => selected.includes(c.id));
  const approveIds = chosen
    .filter((c) => ["review", "rejected"].includes(c.status) && !c.blocked)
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
  const title =
    page === "company"
      ? "公司与产品"
      : page === "settings"
        ? "设置"
        : (nav.find((n) => n.id === page)?.label ?? "工作区");
  const switchPage = (p: string) => {
    setPage(p);
    setActiveId(undefined);
  };
  const toggle = (id: string) =>
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  const pick = (c: Customer) => {
    if (editorDirty && !window.confirm("放弃未保存的修改？")) return;
    setEditorDirty(false);
    setActiveId(c.id);
    localStorage.setItem(focusKey(page), c.id);
    setTab(page === "customers" ? "profile" : "mail");
  };
  async function readImportFile(file: File): Promise<Record<string, string>[]> {
    let data: Record<string, string>[];
    if (/\.xlsx$/i.test(file.name)) {
      const Excel = await import("exceljs");
      const workbook = new Excel.Workbook();
      await workbook.xlsx.load(await file.arrayBuffer());
      const sheet = workbook.worksheets[0];
      if (!sheet) throw new Error("工作簿为空");
      const headers = uniqueImportHeaders(
        Array.from(
          { length: sheet.columnCount },
          (_, i) => sheet.getRow(1).getCell(i + 1).text,
        ),
      );
      data = [];
      sheet.eachRow((row, index) => {
        if (index > 1) {
          const item: Record<string, string> = {};
          headers.forEach((h, i) => {
            const cell = row.getCell(i + 1);
            item[h] = cell.text;
          });
          data.push(item);
        }
      });
    } else {
      const parsed = Papa.parse<Record<string, unknown>>(await file.text(), {
        header: true,
        skipEmptyLines: true,
      });
      if (parsed.errors.length)
        throw new Error("CSV 格式错误，请检查引号和分隔符");
      data = parsed.data.map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([k, v]) => [k, String(v ?? "")]),
        ),
      );
    }
    return data;
  }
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
          <span>公司与产品</span>
        </button>
        <div className="sidebar-bottom">
          {update.status === "ready" && (
            <button
              className="update-pill"
              onClick={() => run(() => api.installUpdate())}
            >
              <ArrowDownToLine size={16} />
              <span>安装新版本</span>
            </button>
          )}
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
            <div className="content-workspace">
              <section
                className={`list-pane ${showDetail ? "with-detail" : ""}`}
              >
                <div className="list-toolbar" ref={toolbarRef}>
                  <div className="tabs">
                    {(page === "review"
                      ? [
                          ["all", "全部"],
                          ["review", "待审批"],
                          ["approved", "已批准"],
                          ["rejected", "待重写"],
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
                            ["sent", "已发送"],
                            ["uncertain", "待核查"],
                          ]
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        className={filter === id ? "selected" : ""}
                        onClick={() => {
                          setFilter(id);
                          setSelected([]);
                        }}
                      >
                        {label}
                        {id === "review" && <span>{reviewCount}</span>}
                      </button>
                    ))}
                  </div>
                  <div className="search">
                    <Search size={15} />
                    <input
                      aria-label="搜索客户"
                      placeholder="搜索客户…"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </div>
                </div>
                {page === "queue" && (
                  <QueueSummary paused={state.queuePaused} />
                )}
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th className="check-col">
                          <input
                            type="checkbox"
                            aria-label="全选当前列表"
                            checked={
                              rows.length > 0 &&
                              rows.every((c) => selected.includes(c.id))
                            }
                            onChange={(e) =>
                              setSelected(
                                e.target.checked ? rows.map((c) => c.id) : [],
                              )
                            }
                          />
                        </th>
                        <th>客户</th>
                        {page === "queue" && <th>邮件主题</th>}
                        {listColumns.map((column) => (
                          <th className="meta-col" key={column.label}>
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
                      {rows.map((c, i) => (
                        <tr
                          key={c.id}
                          className={activeId === c.id ? "active-row" : ""}
                          onClick={() => pick(c)}
                        >
                          <td onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              aria-label={`选择 ${c.name}`}
                              checked={selected.includes(c.id)}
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
                                    mailbox.messages.some(
                                      (mail) =>
                                        messageEmail(mail.from) ===
                                        c.email.toLowerCase(),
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
                            <td className="meta-cell queue-subject-cell">
                              <span title={latest(c)?.subject ?? ""}>
                                {latest(c)?.subject ?? ""}
                              </span>
                            </td>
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
                      ))}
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
                {selected.length > 0 && (
                  <div className="selection-bar">
                    <span>已选 {selected.length} 项</span>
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
                              ).then((ok) => ok && setSelected([]))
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
                              onClick={() => void approve(approveIds)}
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
                        </>
                      )}
                      <button
                        className="icon-button"
                        aria-label="取消选择"
                        onClick={() => setSelected([])}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  </div>
                )}
                <footer className="list-footer">
                  <span>
                    {rows.length} {page === "queue" ? "封邮件" : "位客户"}
                  </span>
                  {state.demo && <span>示例数据 · 不会发送邮件</span>}
                </footer>
              </section>
              {active ? (
                <section className="detail-pane" key={active.id}>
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
                      aria-label="删除客户"
                      title={
                        inFlight(active.status)
                          ? "排队或发送中，先取消再删除"
                          : "删除客户"
                      }
                      disabled={inFlight(active.status)}
                      onClick={() => setCustomerDelete([active.id])}
                    >
                      <Trash2 size={15} />
                    </button>
                    <button
                      className="icon-button"
                      aria-label="禁止或允许联系"
                      onClick={() =>
                        command(
                          { type: "block", ids: [active.id] },
                          active.blocked ? "已允许联系" : "已加入禁止联系名单",
                        )
                      }
                    >
                      <Ban size={16} />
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
                      onClick={() => setTab("profile")}
                    >
                      <Building2 size={14} />
                      客户资料
                    </button>
                    <button
                      className={tab === "mail" ? "selected" : ""}
                      onClick={() => setTab("mail")}
                    >
                      <Mail size={14} />
                      邮件
                    </button>
                    <button
                      className={tab === "replies" ? "selected" : ""}
                      onClick={() => setTab("replies")}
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
                      onClick={() => setTab("research")}
                    >
                      <Globe2 size={14} />
                      客户研究
                      {!!active.sources.length && (
                        <span>{active.sources.length}</span>
                      )}
                    </button>
                    <button
                      className={tab === "history" ? "selected" : ""}
                      onClick={() => setTab("history")}
                    >
                      <Clock3 size={14} />
                      版本
                      {!!active.drafts.length && (
                        <span>{active.drafts.length}</span>
                      )}
                    </button>
                  </div>
                  <div className="detail-scroll">
                    {active.error && (tab === "mail" || tab === "research") && (
                      <div className="warning">
                        {displayError(active.error)}
                      </div>
                    )}
                    {active.blocked && (
                      <div className="warning">此客户已禁止联系</div>
                    )}
                    {tab === "profile" ? (
                      <CustomerProfile customer={active} />
                    ) : tab === "mail" ? (
                      <MailEditor
                        customer={active}
                        company={state.company}
                        senderEmail={
                          state.settings.mailTransport === "codex-gmail" ||
                          state.settings.mailTransport === "google-api"
                            ? mailbox.account || ""
                            : state.settings.smtpUser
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
                              <span className="status approved">已批准</span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  {tab !== "history" && (
                    <div className="detail-actions">
                      <div>
                        {[
                          "review",
                          "approved",
                          "rejected",
                          "failed",
                          "new",
                        ].includes(active.status) && (
                          <>
                            {tab === "mail" && latest(active) && (
                              <button
                                className="button"
                                disabled={busy || editorDirty}
                                onClick={() => {
                                  setSelected([active.id]);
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
                                disabled={busy || editorDirty || active.blocked}
                                onClick={() => {
                                  setSelected([active.id]);
                                  setModal("send");
                                }}
                              >
                                <Send size={15} />
                                发送
                              </button>
                            ) : active.status === "rejected" ? (
                              <button
                                className="button primary"
                                disabled={busy || editorDirty || active.blocked}
                                onClick={() => generate([active.id])}
                              >
                                <Sparkles size={15} />
                                重新生成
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
                                onClick={() => void approve([active.id])}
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
              ) : page === "customers" && showDetail ? (
                <section className="detail-pane detail-placeholder">
                  <span>还没有客户，先导入名单或添加一个客户</span>
                </section>
              ) : null}
            </div>
          </>
        ) : page === "company" ? (
          <CompanyForm
            key={String(state.demo)}
            state={state}
            save={(company) =>
              command({ type: "company", company }, "公司资料已保存")
            }
          />
        ) : page === "settings" ? (
          <SettingsForm
            key={String(state.demo)}
            state={state}
            busy={busy}
            update={update}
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
            check={() => run(() => api.checkUpdate())}
          />
        ) : (
          <GmailInbox />
        )}
      </main>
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
        <MailComposer
          account={replyComposer.account}
          initial={replyComposer}
          close={() => setReplyComposer(undefined)}
        />
      )}

      {modal && (
        <Dialog
          title={
            modal === "import-file"
              ? "导入客户名单"
              : modal === "import"
                ? "添加客户"
                : modal === "reject"
                  ? "驳回重写"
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
              readFile={readImportFile}
              submit={async (customers) => {
                await command(
                  { type: "import", customers },
                  "客户资料已保存，重复邮箱的资料已合并保留",
                );
              }}
              close={() => setModal(null)}
            />
          ) : modal === "import" ? (
            <CustomerForm
              submit={async (customer) => {
                await command(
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
                if (!selected.length) return;
                command(
                  { type: "reject", ids: selected, feedback },
                  "已驳回，可重新生成",
                ).then(() => setModal(null));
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
                {sendIds.length} 封邮件加入发送队列
              </p>
              <div className="send-summary">
                <Mail size={17} />
                {state.settings.smtpUser || "尚未配置发件邮箱"}
              </div>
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
                  disabled={busy || !sendIds.length}
                  onClick={() =>
                    command({ type: "queue", ids: sendIds }, "已加入队列").then(
                      () => setModal(null),
                    )
                  }
                >
                  <Send size={15} />
                  确认加入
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
              await command(
                { type: "customer-edit", id: active.id, customer },
                "客户资料已更新",
              );
              setCustomerEdit(false);
            }}
          />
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
                ).then(() => {
                  setCustomerDelete(undefined);
                  setSelected((list) => list.filter((id) => !ids.includes(id)));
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
function CustomerEditForm({
  customer,
  busy,
  save,
  close,
}: {
  customer: Customer;
  busy: boolean;
  save: (customer: CustomerInput) => Promise<void>;
  close: () => void;
}) {
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const data = Object.fromEntries(
          new FormData(e.currentTarget),
        ) as unknown as CustomerInput;
        // Original imported columns are kept as they are.
        await save({ ...data, sourceRows: customer.sourceRows });
      }}
    >
      <div className="form-grid">
        <label>
          公司名称
          <input name="name" defaultValue={customer.name} maxLength={200} />
        </label>
        <label>
          联系人
          <input
            name="contact"
            defaultValue={customer.contact}
            maxLength={100}
          />
        </label>
        <label className="full">
          邮箱
          <input
            name="email"
            type="email"
            defaultValue={customer.email}
            placeholder="name@company.com"
          />
        </label>
        <label className="full">
          公司网站
          <input
            name="website"
            type="url"
            defaultValue={customer.website}
            placeholder="https://"
          />
        </label>
        <label>
          国家
          <input
            name="country"
            defaultValue={customer.country}
            maxLength={100}
          />
        </label>
        <label>
          行业
          <input
            name="industry"
            defaultValue={customer.industry}
            maxLength={200}
          />
        </label>
      </div>
      <div className="dialog-footer">
        <button type="button" className="button" onClick={close}>
          取消
        </button>
        <button className="button primary" disabled={busy}>
          保存修改
        </button>
      </div>
    </form>
  );
}
function importCounts(
  customers: CustomerInput[],
  existing: Customer[],
): { duplicates: number; added: number } {
  const emails = new Set(
    existing.filter((c) => c.email).map((c) => c.email.toLowerCase()),
  );
  const seenRows = new Set(
    existing
      .filter((c) => !c.email && c.sourceRows?.length)
      .map((c) => JSON.stringify(c.sourceRows)),
  );
  let duplicates = 0;
  let added = 0;
  for (const c of customers) {
    if (c.email) {
      const key = c.email.toLowerCase();
      if (emails.has(key)) {
        duplicates++;
        continue;
      }
      emails.add(key);
      added++;
      continue;
    }
    const rows = c.sourceRows?.length ? JSON.stringify(c.sourceRows) : "";
    if (rows && seenRows.has(rows)) {
      duplicates++;
      continue;
    }
    if (rows) seenRows.add(rows);
    added++;
  }
  return { duplicates, added };
}
function ImportCustomers({
  selectFixed,
  fixedPath,
  existing,
  readFile,
  submit,
  close,
}: {
  selectFixed: () => Promise<{ path: string; imported: number }>;
  fixedPath?: string;
  existing: Customer[];
  readFile: (file: File) => Promise<Record<string, string>[]>;
  submit: (customers: CustomerInput[]) => Promise<void>;
  close: () => void;
}) {
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [mapping, setMapping] = useState<ImportAnalysis["mapping"]>();
  const [fileName, setFileName] = useState("");
  const [path, setPath] = useState(fixedPath ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [result, setResult] = useState<{
    duplicates: number;
    added: number;
  }>();
  const customers = mapping ? importCustomersFromRows(rows, mapping) : [];
  // Counted against the list as it was before the import, so the numbers stay put afterwards.
  const counts = result ?? importCounts(customers, existing);
  const importError = (e: unknown) =>
    (e instanceof Error ? e.message : String(e)).replace(
      /^Error invoking remote method '[^']+': (?:Error: )?/,
      "",
    );
  async function choose(file: File) {
    setBusy(true);
    setError("");
    setMapping(undefined);
    setRows([]);
    setFileName("");
    setDone(false);
    try {
      const parsed = await readFile(file);
      if (!parsed.length) throw new Error("文档中没有可读取的数据");
      setRows(parsed);
      setFileName(file.name);
      setMapping(inferImportMapping(parsed).mapping);
    } catch (e) {
      setError(importError(e));
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!customers.length) return;
    setBusy(true);
    setError("");
    setResult(importCounts(customers, existing));
    try {
      await submit(customers);
      setDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="import-ai-form">
      <div className="import-fixed-row">
        <input
          className="import-fixed-path"
          aria-label="固定名单文件路径"
          readOnly
          value={path}
          placeholder="尚未选择名单文件"
          title={path || "尚未选择名单文件"}
        />
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() =>
            void selectFixed()
              .then((result) => setPath(result.path))
              .catch((e) =>
                setError(e instanceof Error ? e.message : String(e)),
              )
          }
        >
          <FileText size={15} />
          选择文件
        </button>
      </div>
      <label className="import-dropzone">
        <input
          type="file"
          accept=".csv,.xlsx"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void choose(file);
            e.target.value = "";
          }}
        />
        <FileText size={22} />
        <strong>{fileName || "选择客户名单文件"}</strong>
        <span>.xlsx / .csv</span>
      </label>
      {busy && (
        <div className="task-indicator">
          <Loader2 size={15} className="spin" />
          正在识别客户字段…
        </div>
      )}
      {error && <div className="warning">{error}</div>}
      {mapping && !busy && (
        <div className="import-ai-result">
          <div className="import-ai-summary">
            <Sparkles size={16} />
            <span className="import-ai-stats">
              <span>
                导入 <b>{rows.length}</b> 行
              </span>
              <span>
                重复 <b>{counts.duplicates}</b>
              </span>
              <span>
                新增 <b>{counts.added}</b>
              </span>
            </span>
          </div>
          {!!customers.filter((c) => !c.email).length && (
            <p className="subtle-note">
              {customers.filter((c) => !c.email).length}{" "}
              条暂未识别到有效邮箱：仍会保存资料，但不能发送邮件。
            </p>
          )}
        </div>
      )}
      <div className="dialog-footer">
        <button type="button" className="button" onClick={close}>
          关闭
        </button>
        <button
          type="button"
          className="button primary"
          disabled={busy || !customers.length || done}
          onClick={() => void confirm()}
        >
          <Sparkles size={15} />
          确认导入
        </button>
      </div>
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
      {messages.slice(0, 5).map((message) => (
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
function MailEditor({
  customer,
  company,
  senderEmail,
  save,
  busy,
  onDirty,
}: {
  customer: Customer;
  company: Company;
  senderEmail: string;
  save: (s: string, b: string) => void;
  busy: boolean;
  onDirty: (dirty: boolean) => void;
}) {
  const d = latest(customer);
  const [editing, setEditing] = useState(false);
  // Reviewers read the Chinese version first; the original stays one click away.
  const hasTranslation = d ? !!currentTranslation(d) : false;
  const [chinese, setChinese] = useState(hasTranslation);
  const [subject, setSubject] = useState(d?.subject ?? "");
  const [body, setBody] = useState(d?.body ?? "");
  useEffect(() => {
    setSubject(d?.subject ?? "");
    setBody(d?.body ?? "");
    setEditing(false);
  }, [customer.id, d?.version]);
  // A newly saved translation becomes the default reading view.
  useEffect(() => {
    setChinese(hasTranslation);
  }, [customer.id, d?.version, hasTranslation]);
  const readOnly = ["queued", "sending", "sent", "uncertain"].includes(
    customer.status,
  );
  const dirty = !!d && (subject !== d.subject || body !== d.body);
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, customer.id]);
  if (!d)
    return (
      <div className="empty small-empty">
        <FileText size={30} />
        <p>还没有邮件草稿</p>
      </div>
    );
  return (
    <div className="mail-editor">
      <div className="recipient">
        <span>收件人</span>
        <strong>{customer.contact || customer.name}</strong>
        <span className="email-address">&lt;{customer.email}&gt;</span>
        {!readOnly && (
          <button
            type="button"
            className="text-button mail-editor-toggle"
            onClick={() => {
              setChinese(false);
              setEditing(!editing);
            }}
          >
            {editing ? "预览邮件" : "编辑邮件"}
          </button>
        )}
      </div>
      <div className="mail-editor-meta">
        版本 {d.version} · {draftTimeLabel(d.createdAt)} 生成
        {d.durationMs !== undefined &&
          ` · 用时 ${draftDurationLabel(d.durationMs)}`}
      </div>
      <div
        className="mail-language-switch"
        role="group"
        aria-label="邮件阅读语言"
      >
        <button
          type="button"
          aria-pressed={!chinese}
          onClick={() => setChinese(false)}
        >
          原文
        </button>
        <button
          type="button"
          aria-pressed={chinese}
          disabled={dirty}
          title={
            dirty
              ? "请先保存原文修改，再翻译当前版本"
              : "查看中文译文，不会发送给客户"
          }
          onClick={() => {
            setEditing(false);
            setChinese(true);
          }}
        >
          中文翻译
        </button>
      </div>
      {!chinese && (
        <div className="subject-line">
          <input
            aria-label="邮件主题"
            readOnly={readOnly || !editing}
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
          />
        </div>
      )}
      {chinese ? (
        <DraftTranslationView
          customerId={customer.id}
          draft={d}
          company={company}
          senderEmail={senderEmail}
        />
      ) : editing ? (
        <textarea
          className="mail-body"
          aria-label="邮件正文"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          spellCheck={false}
        />
      ) : (
        <div className="mail-outreach-preview">
          <MailHtml
            outgoing
            html={outreachHtml(
              body,
              company,
              businessCardSource(company, senderEmail),
            )}
          />
        </div>
      )}
      {d.feedback && customer.status === "rejected" && (
        <div className="feedback">
          <strong>重写意见</strong>
          <p>{d.feedback}</p>
        </div>
      )}
      {dirty && (
        <div className="save-bar">
          <span>修改后需重新审批</span>
          <button
            className="button primary"
            disabled={busy}
            onClick={() => save(subject, body)}
          >
            保存修改
          </button>
        </div>
      )}
    </div>
  );
}
function QueueSummary({ paused }: { paused: boolean }) {
  const [status, setStatus] = useState<MailQueueStatus>();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let alive = true;
    const load = () =>
      void api
        .getMailQueue()
        .then((next) => {
          if (alive) setStatus(next);
        })
        .catch(() => undefined);
    load();
    const timer = setInterval(load, 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  // The countdown ticks locally so it stays smooth between polls.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  const queued = status?.queued ?? 0,
    isPaused = status?.paused ?? paused,
    sent = status?.dailySent ?? 0,
    limit = status?.dailyLimit ?? 0,
    left = status ? remainingSeconds(status, now) : 0,
    phase = !status
      ? "loading"
      : status.sending
        ? "sending"
        : isPaused
          ? "paused"
          : queued === 0
            ? "idle"
            : left > 0
              ? "waiting"
              : "ready",
    progress = status ? dailyProgress(status) : 0;
  return (
    <div
      className={`queue-summary is-${phase}${phase === "waiting" && left <= 5 ? " is-soon" : ""}`}
    >
      <div className="queue-daily">
        <span className="queue-daily-label">今日已发送</span>
        <strong className="queue-daily-count">
          {sent}
          <small>/{limit}</small>
        </strong>
        <div
          className="queue-meter"
          role="progressbar"
          aria-label="今日发送额度"
          aria-valuemin={0}
          aria-valuemax={limit}
          aria-valuenow={sent}
        >
          <i style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
      </div>
      <div className="queue-next">
        <span className="queue-pulse" aria-hidden="true" />
        <span className="queue-next-label">
          {phase === "loading"
            ? "读取队列状态…"
            : phase === "sending"
              ? "正在发送邮件…"
              : phase === "paused"
                ? "队列已暂停"
                : phase === "idle"
                  ? "暂无排队邮件"
                  : phase === "ready"
                    ? "即将发送下一封"
                    : "下一封邮件"}
        </span>
        {phase === "waiting" && (
          <strong className="queue-countdown" role="timer">
            {countdownText(left)}
          </strong>
        )}
        {queued > 0 && <span className="queue-chip">排队 {queued} 封</span>}
        {(phase === "waiting" || phase === "ready") && status && (
          <span className="queue-timer" aria-hidden="true">
            <i
              style={{
                transform: `scaleX(${intervalProgress(status, now)})`,
              }}
            />
          </span>
        )}
      </div>
    </div>
  );
}
function CustomerForm({
  submit,
  close,
}: {
  submit: (c: CustomerInput) => Promise<void>;
  close: () => void;
}) {
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const d = Object.fromEntries(
          new FormData(e.currentTarget),
        ) as unknown as CustomerInput;
        await submit(d);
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
        <button className="button primary">添加客户</button>
      </div>
    </form>
  );
}
function CompanyForm({
  state,
  save,
}: {
  state: AppState;
  save: (c: AppState["company"]) => void;
}) {
  const [preview, setPreview] = useState<Company>(state.company);
  const [cardOpen, setCardOpen] = useState(false);
  useEffect(() => setPreview(state.company), [state.company]);
  const updatePreview = (event: React.FormEvent<HTMLFormElement>) => {
    const data = new FormData(event.currentTarget);
    setPreview({
      ...state.company,
      ...Object.fromEntries(data),
      attachBusinessCard: data.get("attachBusinessCard") === "on",
    } as Company);
  };
  const previewEmail = state.settings.smtpUser || "dawson@dawnrisecamp.com";
  const saveCard = (image?: string) =>
    save({
      ...state.company,
      attachBusinessCard: preview.attachBusinessCard !== false,
      cardImage: image,
    });
  return (
    <div className="form-page">
      <div className="page-heading">
        <h1>公司与产品</h1>
      </div>
      <form
        onChange={updatePreview}
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          save({
            ...(Object.fromEntries(data) as unknown as AppState["company"]),
            attachBusinessCard: data.get("attachBusinessCard") === "on",
            // The card editor is a dialog, so its image never reaches FormData.
            ...(state.company.cardImage
              ? { cardImage: state.company.cardImage }
              : {}),
          });
        }}
      >
        <div className="settings-section">
          <div className="section-title">
            <Building2 size={18} />
            <h2>公司资料</h2>
          </div>
          <div className="form-grid">
            <label>
              公司名称
              <input name="name" defaultValue={state.company.name} required />
            </label>
            <label>
              网站
              <input
                name="website"
                type="url"
                defaultValue={state.company.website}
              />
            </label>
            <label>
              联系人
              <input
                name="contactName"
                defaultValue={state.company.contactName}
                required
              />
            </label>
            <label>
              联系电话
              <input name="phone" defaultValue={state.company.phone} />
            </label>
            <label>
              地址
              <input name="address" defaultValue={state.company.address} />
            </label>
            <label className="full">
              产品与服务
              <textarea
                name="products"
                rows={4}
                defaultValue={state.company.products}
                required
              />
            </label>
            <label className="full">
              优势与写作约束
              <textarea
                name="advantages"
                rows={3}
                defaultValue={state.company.advantages}
              />
            </label>
            <label>
              邮件语言
              <Select
                name="language"
                ariaLabel="邮件语言"
                defaultValue={state.company.language}
                options={[
                  { value: "English", label: "English" },
                  { value: "简体中文", label: "简体中文" },
                  { value: "Deutsch", label: "Deutsch" },
                  { value: "Français", label: "Français" },
                  { value: "Español", label: "Español" },
                ]}
              />
            </label>
            <label className="full">
              签名
              <textarea
                name="signature"
                rows={3}
                defaultValue={state.company.signature}
              />
            </label>
          </div>
          <div className="company-card-preview">
            <div className="section-title">
              <ImageIcon size={18} />
              <h2>开发信名片预览</h2>
              <button
                type="button"
                className="text-button card-edit-button"
                onClick={() => setCardOpen(true)}
              >
                <Pencil size={13} />
                编辑名片
              </button>
              <label className="card-attach-toggle">
                <input
                  type="checkbox"
                  role="switch"
                  name="attachBusinessCard"
                  defaultChecked={preview.attachBusinessCard !== false}
                />
                附带名片
              </label>
            </div>
            <div
              className={`company-card-frame ${includeBusinessCard(preview) ? "" : "disabled"}`.trim()}
            >
              <img
                src={businessCardDataUrl(preview, previewEmail)}
                alt={`${preview.name || "公司"}开发信名片预览`}
              />
            </div>
            <p>
              {includeBusinessCard(preview)
                ? "发送开发信时，系统会将这张名片自动放在正文和签名后面；修改上方资料后，预览会同步更新。"
                : "已关闭附带名片，开发信只发送正文和签名。修改上方资料后，预览会同步更新。"}
            </p>
          </div>
        </div>
        <button className="button primary">保存资料</button>
      </form>
      {cardOpen && (
        <Dialog
          title="编辑名片"
          close={() => setCardOpen(false)}
          className="business-card-dialog"
        >
          <CardEditor
            company={preview}
            from={previewEmail}
            close={() => setCardOpen(false)}
            save={(image) => {
              saveCard(image);
              setCardOpen(false);
            }}
          />
        </Dialog>
      )}
    </div>
  );
}
function CardEditor({
  company,
  from,
  close,
  save,
}: {
  company: Company;
  from: string;
  close: () => void;
  save: (image?: string) => void;
}) {
  const [image, setImage] = useState<string | undefined>(company.cardImage);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const preview = image ?? businessCardDataUrl(company, from);
  return (
    <div onClick={(event) => event.stopPropagation()}>
      <div className="card-image-preview">
        <img src={preview} alt="名片预览" />
      </div>
      <p className="card-edit-hint">
        {image
          ? "这张图片会原样附在开发信末尾，替换后不再使用内置名片。"
          : "当前使用内置名片，可以上传自己设计好的图片来替换它。"}
      </p>
      {error && <p className="card-edit-error">{error}</p>}
      <div className="dialog-footer">
        {image && (
          <button
            type="button"
            className="text-button"
            onClick={() => {
              setImage(undefined);
              setError("");
            }}
          >
            恢复内置名片
          </button>
        )}
        <label className="button card-image-pick">
          <ImageIcon size={14} />
          {loading ? "正在处理图片…" : image ? "替换图片" : "选择图片"}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-label="选择名片图片"
            disabled={loading}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              setLoading(true);
              setError("");
              try {
                setImage(await prepareCardImage(file));
              } catch (e) {
                setError(e instanceof Error ? e.message : "这张图片无法使用");
              } finally {
                setLoading(false);
              }
            }}
          />
        </label>
        <button type="button" className="button" onClick={close}>
          取消
        </button>
        <button
          type="button"
          className="button primary"
          disabled={loading}
          onClick={() => save(image)}
        >
          保存名片
        </button>
      </div>
    </div>
  );
}
function SettingsForm({
  state,
  save,
  check,
  busy,
  update,
  clearDemo,
}: {
  state: AppState;
  clearDemo: () => void;
  save: (
    s: Settings,
    apiKey?: string,
    smtpPassword?: string,
  ) => Promise<boolean>;
  check: () => void;
  busy: boolean;
  update: UpdateInfo;
}) {
  const s = state.settings;
  const formRef = useRef<HTMLFormElement>(null);
  return (
    <div className="form-page settings-page">
      <div className="page-heading">
        <h1>设置</h1>
      </div>
      {state.demo && (
        <div className="demo-settings">
          <span>示例空间</span>
          <button className="button" onClick={clearDemo}>
            进入真实工作区
            <ArrowRight size={14} />
          </button>
        </div>
      )}
      <form
        ref={formRef}
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const d = new FormData(form);
          const saved = await save(
            {
              ...s,
              provider: String(d.get("provider") || s.provider),
              model: String(d.get("model") || s.model),
              baseUrl: d.get("provider")
                ? String(d.get("baseUrl") ?? "")
                : s.baseUrl,
              smtpHost: d.has("smtpHost")
                ? String(d.get("smtpHost"))
                : s.smtpHost,
              smtpPort: d.has("smtpPort")
                ? Number(d.get("smtpPort"))
                : s.smtpPort,
              smtpUser: d.has("smtpUser")
                ? String(d.get("smtpUser"))
                : s.smtpUser,
              smtpSecure: s.smtpSecure,
              intervalSeconds: Number(d.get("intervalSeconds")),
              dailyLimit: Number(d.get("dailyLimit")),
              generationConcurrency: Number(d.get("generationConcurrency")),
            },
            undefined,
            String(d.get("smtpPassword") || "") || undefined,
          );
          if (saved) {
            const password = form.elements.namedItem(
              "smtpPassword",
            ) as HTMLInputElement | null;
            if (password) password.value = "";
          }
        }}
      >
        <div className="settings-layout">
          <div className="settings-main">
            <ModelSettings settings={s} />
            <MailAccounts settings={s} save={save} busy={busy} />
          </div>
          <aside className="settings-side">
            <section className="settings-section settings-analysis">
              <div className="section-title">
                <Sparkles size={18} />
                <h2>客户分析</h2>
              </div>
              <p className="settings-card-description">
                每位客户由独立智能体处理，最多同时运行 5
                个。修改从下一批任务生效。
              </p>
              <label>
                同时分析客户数
                <Select
                  name="generationConcurrency"
                  ariaLabel="同时分析客户数"
                  defaultValue={String(s.generationConcurrency ?? 3)}
                  options={[1, 2, 3, 4, 5].map((count) => ({
                    value: String(count),
                    label: `${count} 个智能体`,
                  }))}
                />
              </label>
            </section>
            <section className="settings-section settings-policy">
              <div className="section-title">
                <Clock3 size={18} />
                <h2>发送节奏</h2>
              </div>
              <p className="settings-card-description">
                控制自动开发信的发送间隔和每日上限。
              </p>
              <div className="settings-policy-grid">
                <label>
                  间隔（秒）
                  <input
                    name="intervalSeconds"
                    type="number"
                    min={10}
                    defaultValue={s.intervalSeconds}
                  />
                </label>
                <label>
                  每日上限
                  <input
                    name="dailyLimit"
                    type="number"
                    min={1}
                    defaultValue={s.dailyLimit}
                  />
                </label>
              </div>
            </section>
            <section className="settings-section update-section">
              <div className="section-title">
                <ArrowDownToLine size={18} />
                <h2>软件更新</h2>
                <span className="section-tag">0.1.0</span>
              </div>
              <div className="update-row">
                <span>
                  {update.status === "downloading"
                    ? `正在下载 ${Math.round(update.progress ?? 0)}%`
                    : update.status === "ready"
                      ? "更新已下载，可从侧栏安装"
                      : update.status === "error"
                        ? update.error
                        : "已是最新版本"}
                </span>
                <button
                  className="button"
                  type="button"
                  disabled={busy || update.status === "checking"}
                  onClick={check}
                >
                  {update.status === "checking" ? "正在检查" : "检查更新"}
                </button>
              </div>
            </section>
          </aside>
        </div>
        <div className="form-actions">
          <button className="button primary" disabled={busy}>
            保存设置
          </button>
        </div>
      </form>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
