import {
  clearWebsiteDraftMarkers,
  useWebsiteDraft,
} from "../../app/UnsavedChanges";
import {
  KeyRound,
  Loader2,
  LogOut,
  Mail,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  TrendingUp,
} from "lucide-react";
import {
  Activity,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type FormEvent,
} from "react";
import type { SenderAccount } from "../../../shared/domain";
import type { ModelSelection } from "../../../shared/auth";
import { websiteReplySubject } from "../../../shared/website/contact-source";
import { inquirySource, matchesInquiry } from "./inquiry-source";
import {
  defaultSubscriptionThanks,
  type SubscriptionThanksStatus,
} from "../../../shared/website/subscription-thanks";
import {
  websiteInquiryStatuses,
  websiteInquiryStatus as statusOf,
  websitePendingCount,
  type WebsiteInquiriesRequest,
  type WebsiteInquiry,
  type WebsiteInquiryList,
  type WebsiteSubscriptions,
  type WebsiteAnalytics,
  type WebsiteVisitRange,
} from "../../../shared/website/inquiries";
import { api, isDesktop } from "../../bridge";
import { Select } from "../../components/Select";
import {
  WebsiteSubscriptionsPanel,
  WebsiteAnalyticsControls,
  WebsiteAnalyticsPanel,
} from "./WebsiteContactPanels";
import { SubscriptionThanksDialog } from "./SubscriptionThanksDialog";
import { useNewsEditor } from "./useNewsEditor";
import "./website-inquiries.css";

const MailComposer = lazy(() =>
  import("../mail/MailComposer").then((m) => ({ default: m.MailComposer })),
);
const WebsiteNewsPanel = lazy(() =>
  import("./WebsiteNewsPanel").then((m) => ({ default: m.WebsiteNewsPanel })),
);
const WebsiteChatPanel = lazy(() =>
  import("./WebsiteChatPanel").then((m) => ({ default: m.WebsiteChatPanel })),
);
const WebsiteProductsPanel = lazy(() =>
  import("./WebsiteProductsPanel").then((m) => ({
    default: m.WebsiteProductsPanel,
  })),
);
const filters = ["全部状态", ...websiteInquiryStatuses].map((value) => ({
  value,
  label: value,
}));
const contactTabs = [
  { id: "subscriptions", label: "邮件订阅", icon: Mail },
  { id: "list", label: "客户留言", icon: MessageSquare },
  { id: "analytics", label: "访问量", icon: TrendingUp },
] as const;
type ContactTab = (typeof contactTabs)[number]["id"];
const translationOf = (row: WebsiteInquiry) =>
  row.message_zh_source === row.message &&
  (row.message_zh !== row.message || /\p{Script=Han}/u.test(row.message))
    ? row.message_zh?.trim()
    : undefined;
const translationKey = (row: WebsiteInquiry) =>
  JSON.stringify([row.id, row.message]);
type Translation = { loading: true } | { text: string } | { error: string };
const actionError = (cause: unknown) =>
  (cause instanceof Error ? cause.message : String(cause)).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    "",
  );
const formatTime = (value: string) => {
  const date = new Date(
    /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)
      ? value
      : `${value.replace(" ", "T")}Z`,
  );
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
};

export function WebsiteInquiriesPage({
  active,
  newsMode,
  adminMode,
  senderAccounts,
  currentEmail,
  defaultNewsModel,
  pendingCount,
  onPendingCount,
  onChatUnread,
}: {
  active: boolean;
  newsMode: boolean;
  adminMode?: "chat" | "products";
  senderAccounts: SenderAccount[];
  currentEmail?: string;
  defaultNewsModel: ModelSelection;
  pendingCount: number;
  onPendingCount: (count: number) => void;
  onChatUnread: (count: number) => void;
}) {
  const [list, setList] = useState<WebsiteInquiryList>();
  const [adminRefresh, setAdminRefresh] = useState(0);
  const [productsOpened, setProductsOpened] = useState(false);
  const productSession = useRef(new AbortController());
  const [subscriptions, setSubscriptions] = useState<WebsiteSubscriptions>();
  const [thanks, setThanks] = useState<SubscriptionThanksStatus>();
  const [thanksOpen, setThanksOpen] = useState(false);
  const [analytics, setAnalytics] = useState<WebsiteAnalytics>();
  const [editorScope, setEditorScope] = useState<string>();
  const scopeRef = useRef<string | undefined>(undefined);
  const {
    editor: newsEditor,
    setEditor: setNewsEditor,
    jobs: newsJobs,
    articles,
    setArticles,
    revision: newsRevision,
    clear: clearNews,
    saved: newsSaved,
    remove: newsRemoved,
    translate: generateNewsTranslations,
    saveAction: saveNewsAction,
  } = useNewsEditor(defaultNewsModel, () => clearSession());
  useWebsiteDraft(
    "网站文章",
    (!!newsEditor.draft && newsEditor.draft !== newsEditor.baseline) ||
      Object.values(newsJobs).some((job) => job.pending || !!job.error),
  );
  const [tab, setTab] = useState<ContactTab>("list");
  const [days, setDays] = useState<WebsiteVisitRange>(30);
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [sessionChecked, setSessionChecked] = useState(!isDesktop);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(filters[0].value);
  const [selectedId, setSelectedId] = useState<number>();
  const [reply, setReply] = useState<WebsiteInquiry>();
  const [sentId, setSentId] = useState<number>();
  const [translations, setTranslations] = useState<Record<string, Translation>>(
    {},
  );
  const translating = useRef(new Map<string, symbol>());
  const inFlight = useRef(false);
  const refreshPending = useRef(false);
  const clearSession = useCallback(
    (logout = false) => {
      productSession.current.abort();
      productSession.current = new AbortController();
      setConnected(false);
      setList(undefined);
      onPendingCount(0);
      onChatUnread(0);
      translating.current.clear();
      setTranslations({});
      setSubscriptions(undefined);
      setAnalytics(undefined);
      clearNews(logout);
      if (logout) {
        clearWebsiteDraftMarkers();
        scopeRef.current = undefined;
        setEditorScope(undefined);
      }
      setTab("list");
      setSelectedId(undefined);
      setReply(undefined);
      setThanksOpen(false);
      setSentId(undefined);
      setQuery("");
      setFilter(filters[0].value);
    },
    [onChatUnread, onPendingCount, clearNews],
  );
  const run = useCallback(
    async (action: WebsiteInquiriesRequest) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setBusy(true);
      setError("");
      const revision = newsRevision.current;
      try {
        const next = await api.websiteInquiries(action);
        if (!next.connected) {
          clearSession(action.type === "logout");
          if (action.type === "mark-replied")
            setError(
              "网站会话已过期。重新登录后可以更新留言状态，邮件无需重发。",
            );
          else if (action.type !== "logout" && action.type !== "session")
            setError("网站会话已过期，请重新登录。");
        } else if ("editorScope" in next) {
          const scope = next.editorScope;
          if (scopeRef.current && scopeRef.current !== scope) {
            clearWebsiteDraftMarkers();
            clearNews(true);
            productSession.current.abort();
            productSession.current = new AbortController();
          }
          scopeRef.current = scope;
          setEditorScope(scope);
          setConnected(true);
          // Read the currently visible module, even if it changed during login.
          refreshPending.current = true;
        } else if ("list" in next) {
          setList(next.list);
          onPendingCount(websitePendingCount(next.list));
        } else if ("subscriptions" in next) {
          setSubscriptions(next.subscriptions);
        } else if ("analytics" in next) {
          setAnalytics(next.analytics);
        } else if ("articles" in next) {
          if (revision === newsRevision.current) setArticles(next.articles);
        } else if ("deletedSlug" in next) {
          newsRemoved(next.deletedSlug);
        } else if ("article" in next && action.type === "save-news") {
          newsSaved(next.article, action.article);
        }
        return next;
      } catch (cause) {
        setError(actionError(cause));
        return undefined;
      } finally {
        setSessionChecked(true);
        setBusy(false);
        inFlight.current = false;
      }
    },
    [
      clearSession,
      clearNews,
      newsRevision,
      setArticles,
      newsRemoved,
      newsSaved,
      onPendingCount,
    ],
  );

  const requestFor = (next: ContactTab): WebsiteInquiriesRequest =>
    next === "analytics" ? { type: "analytics", days } : { type: next };
  const refreshVisibleTab = useEffectEvent(() => {
    if (!connected) void run({ type: "session" });
    else if (!adminMode)
      void run(newsMode ? { type: "news" } : requestFor(tab));
    else setError("");
  });
  const refreshChangedCount = useEffectEvent(() => {
    if (
      active &&
      !adminMode &&
      !newsMode &&
      tab === "list" &&
      list &&
      websitePendingCount(list) !== pendingCount
    )
      void run({ type: "list" });
  });
  useEffect(() => {
    refreshChangedCount();
  }, [pendingCount]);
  useEffect(() => {
    refreshPending.current = active && isDesktop;
  }, [active, newsMode, adminMode]);
  useEffect(() => {
    if (adminMode === "products") setProductsOpened(true);
  }, [adminMode]);
  useEffect(() => {
    if (!refreshPending.current || busy || inFlight.current) return;
    refreshPending.current = false;
    refreshVisibleTab();
  }, [active, newsMode, adminMode, busy, connected]);
  useEffect(() => {
    if (!active || !isDesktop) return;
    let current = true;
    let receivedEvent = false;
    const apply = (status: SubscriptionThanksStatus) => {
      setThanks(status);
      if (status.rows) setSubscriptions(status.rows);
      if (!status.connected) clearSession();
    };
    const unsubscribe = api.onSubscriptionThanks((status) => {
      receivedEvent = true;
      apply(status);
    });
    void api
      .getSubscriptionThanks()
      .then((status) => {
        if (current && !receivedEvent) apply(status);
      })
      .catch(() => {});
    return () => {
      current = false;
      unsubscribe();
    };
  }, [active, clearSession]);
  const todayVisits = analytics?.daily.at(-1)?.pageViews;
  function switchTab(next: ContactTab) {
    if (busy || next === tab) return;
    setTab(next);
    setError("");
    if (
      next === "list" ||
      (next === "subscriptions" && !subscriptions) ||
      (next === "analytics" && analytics?.rangeDays !== days)
    ) {
      void run(requestFor(next));
    }
  }
  const search = query.trim().toLowerCase();
  const rows =
    list?.inquiries.filter(
      (row) =>
        (filter === filters[0].value || statusOf(row) === filter) &&
        (!search || matchesInquiry(row, search, translationOf(row))),
    ) ?? [];
  const selected = rows.find((row) => row.id === selectedId) ?? rows[0];
  const translationState = selected
    ? translations[translationKey(selected)]
    : undefined;
  const translate = useCallback(async (inquiry: WebsiteInquiry) => {
    const key = translationKey(inquiry);
    if (translating.current.has(key)) return;
    const request = Symbol();
    translating.current.set(key, request);
    setTranslations((previous) => ({ ...previous, [key]: { loading: true } }));
    let result: Translation;
    try {
      const response = await api.websiteInquiries({
        type: "translate",
        id: inquiry.id,
      });
      if (!response.connected) throw new Error("网站会话已过期，请重新登录。");
      const row =
        "list" in response &&
        response.list.inquiries.find((item) => item.id === inquiry.id);
      const text =
        row && row.message === inquiry.message ? translationOf(row) : undefined;
      if (!text)
        throw new Error("暂时无法取得有效中文译文，请刷新留言后重试。");
      result = { text };
    } catch (cause) {
      result = { error: actionError(cause) };
    }
    if (translating.current.get(key) !== request) return;
    translating.current.delete(key);
    setTranslations((previous) => ({ ...previous, [key]: result }));
  }, []);
  useEffect(() => {
    if (
      active &&
      !adminMode &&
      !newsMode &&
      tab === "list" &&
      !busy &&
      selected?.message.trim() &&
      !translationOf(selected) &&
      !translationState
    )
      void translate(selected);
  }, [
    active,
    adminMode,
    busy,
    newsMode,
    selected,
    tab,
    translate,
    translationState,
  ]);
  const replyTranslation = reply
    ? translations[translationKey(reply)]
    : undefined;
  const sender =
    senderAccounts.find(
      (row) => row.email.toLowerCase() === currentEmail?.toLowerCase(),
    ) ?? senderAccounts[0];
  const canReply =
    !!selected && /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(selected.email);

  function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get("password") ?? "").trim();
    const remember = fields.has("remember");
    const input = form.elements.namedItem("password");
    if (input instanceof HTMLInputElement) input.value = "";
    if (password) void run({ type: "login", password, remember });
    else setError("请输入网站后台密码");
  }

  return (
    <div className="website-inquiries-page">
      <header className="page-heading">
        <h1>
          {adminMode === "chat"
            ? "在线对话"
            : adminMode === "products"
              ? "网站商品"
              : newsMode
                ? "新闻发布"
                : "网站联系"}
        </h1>
        {connected && (
          <div className="heading-actions">
            <button
              className="button"
              type="button"
              disabled={busy}
              onClick={() => {
                if (adminMode) setAdminRefresh((value) => value + 1);
                else void run(newsMode ? { type: "news" } : requestFor(tab));
              }}
            >
              <RefreshCw size={15} className={busy ? "spin" : ""} /> 刷新
            </button>
            <button
              className="button"
              type="button"
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    "退出网站后台会清除本次会话中未保存的文章、译文和商品编辑。确定退出？",
                  )
                )
                  void run({ type: "logout" });
              }}
            >
              <LogOut size={15} /> 退出网站后台
            </button>
          </div>
        )}
      </header>
      <div className="website-inquiries-workspace">
        {editorScope && (productsOpened || adminMode === "products") && (
          <Activity
            key={editorScope}
            mode={connected && adminMode === "products" ? "visible" : "hidden"}
          >
            <Suspense
              fallback={
                <p className="website-contact-loading">正在打开商品编辑器…</p>
              }
            >
              <WebsiteProductsPanel
                refresh={adminRefresh}
                disconnected={clearSession}
                defaultModel={defaultNewsModel}
                session={productSession.current.signal}
              />
            </Suspense>
          </Activity>
        )}
        {connected && error && (
          <p className="website-inquiries-error" role="alert">
            {error}
          </p>
        )}
        {!sessionChecked ? (
          <p className="website-contact-loading" role="status">
            <Loader2 size={16} className="spin" aria-hidden="true" />{" "}
            正在读取网站数据…
          </p>
        ) : !connected ? (
          <div className="website-inquiries-login">
            <div className="website-inquiries-login-card">
              <div className="website-inquiries-login-icon">
                <KeyRound size={22} aria-hidden="true" />
              </div>
              <h2>连接 Dawnrise Camp</h2>
              {editorScope && (
                <p>
                  会话已过期。未保存的编辑暂留在本窗口，请使用原身份重新登录后核对并保存。
                </p>
              )}
              {!isDesktop && <p>请在 IntelMail 桌面端连接网站后台。</p>}
              {isDesktop && (
                <form onSubmit={login} aria-busy={busy}>
                  <label>
                    网站后台密码
                    <input
                      name="password"
                      type="password"
                      autoComplete="current-password"
                      required
                      maxLength={4096}
                      disabled={busy}
                    />
                  </label>
                  <label className="website-inquiries-remember">
                    <input
                      name="remember"
                      type="checkbox"
                      defaultChecked
                      disabled={busy}
                    />
                    <span>记住登录状态</span>
                  </label>
                  {error && (
                    <div className="website-inquiries-error" role="alert">
                      {error}
                    </div>
                  )}
                  <button
                    className="button primary"
                    disabled={busy}
                    type="submit"
                  >
                    {busy && (
                      <Loader2 size={15} className="spin" aria-hidden="true" />
                    )}
                    {busy ? "正在连接…" : "登录网站后台"}
                  </button>
                  {error && !busy && (
                    <button
                      className="button"
                      type="button"
                      onClick={() => void run({ type: "session" })}
                    >
                      重试连接
                    </button>
                  )}
                </form>
              )}
            </div>
          </div>
        ) : adminMode === "chat" ? (
          <Suspense
            fallback={
              <p className="website-contact-loading">正在打开在线对话…</p>
            }
          >
            <WebsiteChatPanel
              refresh={adminRefresh}
              disconnected={clearSession}
              onUnread={onChatUnread}
            />
          </Suspense>
        ) : adminMode === "products" ? null : newsMode ? (
          <Suspense
            fallback={
              <p className="website-contact-loading" role="status">
                正在打开文章编辑器…
              </p>
            }
          >
            <WebsiteNewsPanel
              articles={articles}
              draft={newsEditor.draft}
              baseline={newsEditor.baseline}
              busy={busy}
              defaultModel={defaultNewsModel}
              translationJobs={newsJobs}
              select={(draft, baseline) => setNewsEditor({ draft, baseline })}
              change={(draft) =>
                setNewsEditor((current) => ({ ...current, draft }))
              }
              translate={generateNewsTranslations}
              save={async (article) => {
                const result = await run(
                  saveNewsAction(article, newsEditor.baseline),
                );
                return !!result?.connected && "article" in result;
              }}
              remove={async (slug) => {
                const result = await run({ type: "delete-news", slug });
                return !!result?.connected && "deletedSlug" in result;
              }}
            />
          </Suspense>
        ) : (
          <>
            <nav className="website-contact-tabs" aria-label="网站联系分类">
              {contactTabs.map(({ id, label, icon: Icon }) => (
                <button
                  className="button"
                  key={id}
                  type="button"
                  aria-pressed={tab === id}
                  disabled={busy && tab !== id}
                  onClick={() => switchTab(id)}
                >
                  <Icon size={15} aria-hidden="true" /> {label}
                  {id === "analytics" && todayVisits !== undefined && (
                    <span className="website-contact-day">
                      今日 +{todayVisits.toLocaleString("zh-CN")}
                    </span>
                  )}
                </button>
              ))}
              {tab === "list" && list && (
                <div
                  className="website-inbox-toolbar"
                  role="search"
                  aria-label="筛选客户留言"
                >
                  <label className="website-inquiries-search">
                    <Search size={16} aria-hidden="true" />
                    <input
                      type="search"
                      aria-label="搜索网站留言"
                      placeholder="搜索"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                  </label>
                  <Select
                    ariaLabel="留言状态"
                    value={filter}
                    options={filters}
                    onChange={setFilter}
                  />
                  <span
                    className="website-inquiries-count"
                    title={
                      list.summary.total > list.inquiries.length
                        ? `已加载最近 ${list.inquiries.length} 条`
                        : undefined
                    }
                  >
                    {rows.length} 条
                  </span>
                </div>
              )}
              {tab === "subscriptions" && (
                <div className="subscription-thanks-controls">
                  {thanks?.syncedAt && (
                    <span>
                      上次同步{" "}
                      {new Date(thanks.syncedAt).toLocaleTimeString("zh-CN", {
                        hour12: false,
                      })}
                    </span>
                  )}
                  <button
                    className="button"
                    type="button"
                    onClick={() => setThanksOpen(true)}
                  >
                    <Mail size={15} aria-hidden="true" /> 自动感谢信
                    {thanks?.config.enabled && (
                      <span className="website-contact-day">已开启</span>
                    )}
                  </button>
                </div>
              )}
              {tab === "analytics" && (
                <WebsiteAnalyticsControls
                  busy={busy}
                  days={days}
                  changeRange={(nextDays) => {
                    setDays(nextDays);
                    void run({ type: "analytics", days: nextDays });
                  }}
                />
              )}
            </nav>
            {tab === "subscriptions" ? (
              <>
                {thanks?.error && (
                  <p className="website-inquiries-error" role="alert">
                    {thanks.error}
                  </p>
                )}
                <WebsiteSubscriptionsPanel
                  rows={subscriptions}
                  busy={busy}
                  formatTime={formatTime}
                  outcomes={thanks?.outcomes}
                />
              </>
            ) : tab === "analytics" ? (
              <WebsiteAnalyticsPanel
                analytics={
                  analytics?.rangeDays === days ? analytics : undefined
                }
                busy={busy}
              />
            ) : !list ? (
              busy && (
                <p className="website-contact-loading" role="status">
                  正在读取留言…
                </p>
              )
            ) : (
              <div className="website-inquiries-split">
                <div className="website-inquiries-inbox">
                  <ul
                    className="website-inquiries-list"
                    aria-label="客户留言列表"
                  >
                    {rows.map((row) => (
                      <li key={row.id}>
                        <button
                          type="button"
                          className="website-inquiry-row"
                          aria-pressed={row.id === selected?.id}
                          title={row.email}
                          onClick={() => setSelectedId(row.id)}
                        >
                          <span>
                            <strong>{row.name}</strong>
                            <time>{formatTime(row.created_at)}</time>
                          </span>
                          <span className="website-inquiry-row-meta">
                            <span
                              className="website-inquiry-status"
                              data-status={statusOf(row)}
                            >
                              {statusOf(row)}
                            </span>
                            <span className="website-inquiry-preview">
                              {row.country
                                ? "批发询价 · "
                                : row.category_slug
                                  ? "品类询盘 · "
                                  : ""}
                              {row.message}
                            </span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
                {selected ? (
                  <InquiryDetail
                    key={selected.id}
                    inquiry={selected}
                    translationState={translationState}
                    onTranslate={() => void translate(selected)}
                    replyDisabled={!sender || !canReply}
                    replyHint={
                      !sender
                        ? "请先在「设置 → 邮箱账户」配置发件邮箱。"
                        : !canReply
                          ? "这条留言的客户邮箱格式无效。"
                          : undefined
                    }
                    sent={sentId === selected.id}
                    busy={busy}
                    onReply={() => setReply(selected)}
                    onMarkReplied={() =>
                      void run({ type: "mark-replied", id: selected.id })
                    }
                  />
                ) : (
                  <div className="website-inquiries-empty">
                    <MessageSquare size={25} aria-hidden="true" />
                    <p>
                      {list.inquiries.length
                        ? "没有符合筛选条件的留言"
                        : "网站暂无客户留言"}
                    </p>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
      {active && thanksOpen && (
        <SubscriptionThanksDialog
          config={thanks?.config ?? defaultSubscriptionThanks}
          senders={senderAccounts}
          close={() => setThanksOpen(false)}
        />
      )}
      {active && reply && sender && (
        <Suspense fallback={<div role="status">正在打开邮件回复…</div>}>
          <MailComposer
            account={sender.email}
            websiteReply={{
              to: reply.email,
              subject: websiteReplySubject(reply.locale),
              messageTranslation:
                translationOf(reply) ??
                (replyTranslation && "text" in replyTranslation
                  ? replyTranslation.text
                  : undefined),
              receivedAt: formatTime(reply.created_at),
              customer: {
                name: reply.name,
                company: inquirySource(reply).company,
                locale: reply.locale,
                message: reply.message,
              },
              onSent: () => {
                setSentId(reply.id);
                if (statusOf(reply) === "待处理")
                  void run({ type: "mark-replied", id: reply.id });
              },
            }}
            close={() => setReply(undefined)}
          />
        </Suspense>
      )}
    </div>
  );
}

function InquiryDetail({
  inquiry,
  translationState,
  onTranslate,
  replyDisabled,
  replyHint,
  sent,
  busy,
  onReply,
  onMarkReplied,
}: {
  inquiry: WebsiteInquiry;
  translationState?: Translation;
  onTranslate: () => void;
  replyDisabled: boolean;
  replyHint?: string;
  sent: boolean;
  busy: boolean;
  onReply: () => void;
  onMarkReplied: () => void;
}) {
  const translation =
    translationOf(inquiry) ??
    (translationState && "text" in translationState
      ? translationState.text
      : undefined);
  const status = statusOf(inquiry);
  const source = inquirySource(inquiry);
  const initials = inquiry.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => Array.from(part)[0])
    .join("")
    .toUpperCase();

  return (
    <article className="website-inquiry-detail">
      <header className="website-inquiry-heading">
        <div className="website-inquiry-person">
          <span className="website-inquiry-avatar" aria-hidden="true">
            {initials || <Mail size={19} />}
          </span>
          <div className="website-inquiry-identity">
            <div className="website-inquiry-name">
              <h2>{inquiry.name}</h2>
              <span className="website-inquiry-status" data-status={status}>
                {status}
              </span>
            </div>
            <span>{inquiry.email}</span>
          </div>
        </div>
        <div className="website-inquiry-actions">
          {status === "待处理" && (
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={onMarkReplied}
            >
              标记为已回复
            </button>
          )}
          <button
            type="button"
            className="button primary"
            disabled={replyDisabled}
            onClick={onReply}
          >
            <Send size={15} aria-hidden="true" /> 邮件回复
          </button>
        </div>
      </header>
      <div className="website-inquiry-reading">
        {replyHint && <p className="website-inquiry-hint">{replyHint}</p>}
        {sent && status === "待处理" && (
          <p className="website-inquiry-hint" role="status">
            邮件已发送，可以将网站留言标记为已回复。
          </p>
        )}
        <div className="website-inquiry-message">
          <section aria-label="留言原文">
            <h3>{source.title ? `${source.title} · 留言原文` : "留言原文"}</h3>
            <p lang="">{inquiry.message}</p>
          </section>
          <section aria-label="中文译文" lang="zh-CN">
            <h3>中文译文</h3>
            {translation ? (
              <p>{translation}</p>
            ) : translationState && "error" in translationState ? (
              <>
                <p className="website-inquiry-hint" role="status">
                  {translationState.error}
                </p>
                <button
                  type="button"
                  className="text-button"
                  onClick={onTranslate}
                >
                  重试翻译
                </button>
              </>
            ) : (
              <p className="website-inquiry-hint" role="status">
                {inquiry.message.trim() ? "正在翻译…" : "留言没有正文"}
              </p>
            )}
          </section>
        </div>
        <section className="website-inquiry-contact" aria-label="联系信息">
          <h3>联系信息</h3>
          <dl className="website-inquiry-meta">
            {source.company && (
              <div>
                <dt>公司</dt>
                <dd>{source.company}</dd>
              </div>
            )}
            <div>
              <dt>留言时间</dt>
              <dd>{formatTime(inquiry.created_at)}</dd>
            </div>
            {inquiry.phone && (
              <div>
                <dt>电话</dt>
                <dd>{inquiry.phone}</dd>
              </div>
            )}
            {source.details.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </article>
  );
}
