import { GmailConnect } from "./GmailConnect";
import { MailSearchPanel } from "./MailSearch";
import { Select } from "../../components/Select";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  Mail,
  MailOpen,
  Inbox,
  Loader2,
  RefreshCw,
  ArrowLeft,
  ChevronDown,
  ListChecks,
  Check,
  SquarePen,
  Files,
  Reply,
  CheckCheck,
  Send,
  Trash2,
  Repeat,
} from "lucide-react";
import { api } from "../../bridge";
import { Dialog } from "../../components/Dialog";
import { MailHtml } from "../../components/MailHtml";
import { cleanMailTemplateMarkers } from "../../../shared/composer/mail-template";
import { SenderBadge } from "../../components/SenderBadge";
import { LinkifiedText } from "../../components/LinkifiedText";
import type { MailDraft } from "../../../shared/mail/outgoing";
import {
  mailboxContext,
  sameMessage,
  recentMailboxLimit,
  type InboxMessage,
  type MailboxSnapshot,
} from "../../../shared/mail/gmail";
import { friendly, useGmail } from "./useMailbox";

const DraftLibrary = lazy(() =>
  import("./DraftLibrary").then((m) => ({ default: m.DraftLibrary })),
);
const MailComposer = lazy(() =>
  import("./MailComposer").then((m) => ({ default: m.MailComposer })),
);

function dateValue(value: string) {
  return new Date(
    /^\d{10,13}$/.test(value)
      ? Number(value) * (value.length === 10 ? 1000 : 1)
      : value,
  );
}
function dateText(value: string, full = false) {
  const date = dateValue(value);
  if (!Number.isFinite(date.getTime())) return value || "时间未知";
  return date.toLocaleString(
    "zh-CN",
    full
      ? {
          year: "numeric",
          month: "long",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        }
      : {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        },
  );
}
function sender(value: string) {
  const name = value
    .match(/^(.*?)\s*</)?.[1]
    ?.replace(/^["']|["']$/g, "")
    .trim();
  return name || value;
}
function address(value: string) {
  return value.match(/<([^>]+)>/)?.[1] ?? value;
}
function ReadBadge({ unread }: { unread: boolean }) {
  return (
    <span className={`gmail-read-badge ${unread ? "is-unread" : "is-read"}`}>
      {unread ? (
        <Mail size={11} aria-hidden="true" />
      ) : (
        <MailOpen size={11} aria-hidden="true" />
      )}
      {unread ? "未读" : "已读"}
    </span>
  );
}
type CachedMailTranslation = {
  subject: string;
  body: string;
  htmlBody?: string;
  sourceSubject: string;
  sourceBody: string;
  sourceHtmlBody: string;
};
const MAX_TRANSLATION_CACHE = 100;
const cachedMailTranslations = new Map<string, CachedMailTranslation>();
function rememberMailTranslation(key: string, entry: CachedMailTranslation) {
  cachedMailTranslations.delete(key);
  cachedMailTranslations.set(key, entry);
  while (cachedMailTranslations.size > MAX_TRANSLATION_CACHE) {
    const oldest = cachedMailTranslations.keys().next().value;
    if (oldest !== undefined) cachedMailTranslations.delete(oldest);
    else break;
  }
}

export default function MailboxPage({
  snapshot,
  customers = [],
}: {
  snapshot: MailboxSnapshot;
  customers?: { id: string; name: string; email: string }[];
}) {
  const { status, error: statusError } = useGmail();
  const [operationError, setOperationError] = useState("");
  const [libraryAccount, setLibraryAccount] = useState<string>();
  const [composer, setComposer] = useState<{
    account: string;
    draft?: MailDraft;
  } | null>(null);
  const [replyBusy, setReplyBusy] = useState(false);
  const [linkMail, setLinkMail] = useState<{
    account: string;
    messageId: string;
  }>();
  const [linkQuery, setLinkQuery] = useState("");
  const [linking, setLinking] = useState(false);
  const [linkedMailId, setLinkedMailId] = useState("");
  const [selection, setSelection] = useState<{
    key: string;
    mail: InboxMessage;
  }>();
  const [loadingId, setLoadingId] = useState(""),
    [translations, setTranslations] = useState<
      Record<string, CachedMailTranslation>
    >(() => Object.fromEntries(cachedMailTranslations)),
    [translatingKeys, setTranslatingKeys] = useState<Record<string, boolean>>(
      {},
    ),
    [showOriginal, setShowOriginal] = useState(false),
    [confirmDelete, setConfirmDelete] = useState<{
      key: string;
      error?: string;
      ids: string[];
      subject?: string;
    } | null>(null),
    [deleting, setDeleting] = useState(false),
    [selectedIds, setSelectedIds] = useState<string[]>([]),
    [selectMode, setSelectMode] = useState(false),
    [bulkBusy, setBulkBusy] = useState(false),
    [filter, setFilter] = useState<"all" | "unread" | "read">("all"),
    [folder, setFolder] = useState<"inbox" | "sent">("inbox"),
    [sentMessages, setSentMessages] = useState<{
      key: string;
      rows: InboxMessage[];
    }>(),
    [sentLoading, setSentLoading] = useState(false);
  const [searchMessages, setSearchMessages] = useState<InboxMessage[]>();
  const [switchingMailbox, setSwitchingMailbox] = useState(false);
  const sentRequest = useRef(0);
  const request = useRef(0),
    mounted = useRef(true),
    bodyCache = useRef(new Map<string, InboxMessage>()),
    restoredEntry = useRef(""),
    restoreRequested = useRef("");
  const accountKey = mailboxContext(status);
  const currentMailbox =
    snapshot.account === status.email &&
    (!snapshot.context || snapshot.context === accountKey);
  const mailboxVisible =
    status.connected ||
    switchingMailbox ||
    (status.flow === "authorizing" && !!status.email);
  useEffect(() => {
    if (!currentMailbox || !snapshot.searchReadStates) return;
    setSearchMessages((rows) =>
      rows?.map((row) => ({
        ...row,
        unread: snapshot.searchReadStates?.[row.id] ?? row.unread,
      })),
    );
  }, [snapshot.revision, status.email]);
  const viewKey = `${accountKey}:${folder}`;
  const accountRef = useRef(viewKey);
  accountRef.current = viewKey;
  function failed(action: string, error: unknown) {
    if (mounted.current && accountRef.current === viewKey)
      setOperationError(`${action}未完成。${friendly(error)}`);
  }
  useEffect(() => {
    setOperationError("");
    setConfirmDelete(null);
  }, [viewKey]);
  const messages =
    searchMessages ??
    (mailboxVisible && folder === "sent"
      ? sentMessages?.key === viewKey
        ? sentMessages.rows
        : []
      : currentMailbox && mailboxVisible
        ? snapshot.messages
        : []);
  const selected =
    selection?.key === viewKey &&
    mailboxVisible &&
    sameMessage(
      messages.find((m) => m.id === selection.mail.id),
      selection.mail,
    )
      ? selection.mail
      : undefined;
  const selectedUnread = selected
    ? (messages.find((row) => row.id === selected.id)?.unread ??
      selected.unread)
    : false;
  // Keep translations separate for every mailbox and folder. Source text is
  // retained too, so an updated message can never show an outdated translation.
  const selectedSource = selected
    ? (bodyCache.current.get(selected.id) ?? selected)
    : undefined;
  const translationKey = selectedSource
    ? `${status.provider || "mail"}:${(status.email || "").toLowerCase()}:${folder}:${selectedSource.id}`
    : "";
  const savedTranslation = translationKey
    ? translations[translationKey]
    : undefined;
  const translation =
    savedTranslation &&
    selectedSource &&
    savedTranslation.sourceSubject === selectedSource.subject &&
    savedTranslation.sourceBody ===
      (selectedSource.body || selectedSource.snippet) &&
    savedTranslation.sourceHtmlBody === (selectedSource.htmlBody || "")
      ? savedTranslation
      : undefined;
  const translationBusy = !!(translationKey && translatingKeys[translationKey]);
  const selectedKeyRef = useRef(translationKey);
  selectedKeyRef.current = translationKey;
  const marking = !!selected && snapshot.updatingIds.includes(selected.id);
  const unreadCount = messages.filter((row) => row.unread).length;
  const rows = messages.filter(
    (row) =>
      filter === "all" || (filter === "unread" ? row.unread : !row.unread),
  );
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current++;
    };
  }, []);
  useEffect(() => {
    if (switchingMailbox) return;
    request.current++;
    setSelection(undefined);
    setLoadingId("");
    setFilter("all");
    setFolder("inbox");
    setSearchMessages(undefined);
    setSentMessages(undefined);
    setSelectedIds([]);
    setSelectMode(false);
    bodyCache.current.clear();
  }, [accountKey, status.connected, switchingMailbox]);
  useEffect(() => {
    if (!mailboxVisible) return;
    request.current++;
    setSelection(undefined);
    setLoadingId("");
    setFilter("all");
    setSelectedIds([]);
    setSelectMode(false);
    bodyCache.current.clear();
  }, [folder, mailboxVisible]);
  async function loadSent(key: string, showCached = false) {
    const serial = ++sentRequest.current;
    const current = () =>
      mounted.current &&
      sentRequest.current === serial &&
      accountRef.current === key;
    setSentLoading(true);
    if (showCached) {
      try {
        const rows = await api.getCachedSentMail();
        if (current() && rows.length) setSentMessages({ key, rows });
      } catch {
        // The live list is still available if local cache cannot be read.
      }
    }
    if (!current()) return;
    try {
      const rows = await api.gmailSent();
      if (current()) setSentMessages({ key, rows });
    } catch (error) {
      if (current()) failed("刷新发件箱", error);
    } finally {
      if (current()) setSentLoading(false);
    }
  }
  useEffect(() => {
    if (folder === "sent" && status.connected && !switchingMailbox)
      void loadSent(viewKey, true);
    return () => {
      sentRequest.current++;
    };
  }, [folder, status.connected, switchingMailbox, viewKey]);

  async function refresh() {
    setOperationError("");
    if (folder === "sent") {
      await loadSent(viewKey);
      return;
    }
    try {
      await api.syncMailbox();
    } catch (error) {
      failed("刷新邮箱", error);
    }
  }
  async function loadMore() {
    if (folder === "sent") return;
    try {
      await api.loadMoreMail();
    } catch (error) {
      failed("加载更多邮件", error);
    }
  }
  async function switchMailbox(accountId: string) {
    if (!accountId || switchingMailbox) return;
    if (mailboxAccounts.find((account) => account.active)?.id === accountId)
      return;
    setSwitchingMailbox(true);
    try {
      await api.gmailAction({ type: "switch-mailbox", accountId });
    } catch (error) {
      if (mounted.current)
        setOperationError(`切换邮箱未完成。${friendly(error)}`);
    } finally {
      if (mounted.current) setSwitchingMailbox(false);
    }
  }
  function openFolder(next: "inbox" | "sent") {
    if (next === folder) return;
    setSearchMessages(undefined);
    // A mail picked in one folder must not stay in the reader of the other.
    request.current++;
    setSelection(undefined);
    setLoadingId("");
    setShowOriginal(false);
    setSelectedIds([]);
    setFolder(next);
    setSentLoading(next === "sent");
  }
  const selectionStorageKey = `intelmail:last-mail:${status.provider || "mail"}:${status.email || ""}:${folder}`;
  function rememberSelection(id: string) {
    try {
      localStorage.setItem(selectionStorageKey, id);
    } catch {
      /* Selection memory is optional and must not affect mail reading. */
    }
  }
  async function read(row: InboxMessage) {
    rememberSelection(row.id);
    const serial = ++request.current,
      key = viewKey;
    const merge = (mail: InboxMessage): InboxMessage => ({
      ...row,
      ...mail,
      from: mail.from || row.from,
      date: mail.date || row.date,
      snippet: mail.snippet || row.snippet,
      subject: mail.subject === "（无主题）" ? row.subject : mail.subject,
    });
    setOperationError("");
    const hit = bodyCache.current.get(row.id);
    const cached = hit && sameMessage(row, hit) ? hit : undefined;
    if (!cached) bodyCache.current.delete(row.id);
    // Display cached content immediately, but still confirm a read when
    // the user opens a message that has since been marked unread.
    setSelection({ key, mail: cached ? merge(cached) : row });
    setShowOriginal(false);
    if (
      cached &&
      (!row.unread || !status.readStateSupported || folder === "sent")
    ) {
      setLoadingId("");
      return;
    }
    setLoadingId(cached ? "" : row.id);
    try {
      const mail = await api.gmailRead(row.id, accountKey);
      if (!sameMessage(row, mail))
        throw new Error("邮件内容已变化，请刷新列表后重新打开");
      if (
        mounted.current &&
        serial === request.current &&
        accountRef.current === key
      ) {
        bodyCache.current.set(row.id, mail);
        while (bodyCache.current.size > 30)
          bodyCache.current.delete(bodyCache.current.keys().next().value!);
        setSelection({ key, mail: merge(mail) });
      }
    } catch (error) {
      if (serial === request.current) failed("读取邮件", error);
    } finally {
      if (mounted.current && serial === request.current) setLoadingId("");
    }
  }
  useEffect(() => {
    if (
      !status.connected ||
      !messages.length ||
      restoredEntry.current === viewKey
    )
      return;
    let saved = "";
    try {
      saved = localStorage.getItem(selectionStorageKey) || "";
    } catch {}
    const requestKey = `${viewKey}:${saved}:${snapshot.limit}`;
    if (restoreRequested.current === requestKey) return;
    const row = messages.find((mail) => mail.id === saved);
    const restore = (target: InboxMessage) => {
      restoredEntry.current = viewKey;
      // Opening the mailbox must not consume an unread message.
      if (folder === "sent" || !target.unread) void read(target);
    };
    if (
      folder === "inbox" &&
      saved &&
      !row &&
      snapshot.hasMore &&
      snapshot.limit < 200
    ) {
      restoreRequested.current = requestKey;
      void api.loadMoreMail().catch(() => {
        if (mounted.current && restoredEntry.current !== viewKey) {
          restore(messages[0]);
        }
      });
      return;
    }
    restoreRequested.current = requestKey;
    restore(row ?? messages[0]);
  }, [
    viewKey,
    folder,
    messages,
    selectionStorageKey,
    snapshot.hasMore,
    snapshot.limit,
    status.connected,
  ]);
  async function toggleRead() {
    if (!selected || folder === "sent") return;
    const id = selected.id,
      key = viewKey;
    try {
      const result = await api.gmailSetUnread(id, !selectedUnread, accountKey);
      if (mounted.current && accountRef.current === key)
        setSelection((previous) =>
          previous?.mail.id === id
            ? { ...previous, mail: { ...previous.mail, unread: result.unread } }
            : previous,
        );
    } catch (error) {
      failed("修改已读状态", error);
    }
  }
  async function deleteSelected(ids = selected ? [selected.id] : []) {
    const key = viewKey;
    if (!ids.length) return;
    const isSent = folder === "sent";
    setOperationError("");
    setDeleting(true);
    try {
      const result = await api.gmailDeleteMany(ids, accountKey);
      const gone = new Set(result.ids);
      if (!mounted.current || accountRef.current !== key) return;
      for (const id of gone) bodyCache.current.delete(id);
      const remaining = ids.filter((id) => !gone.has(id));
      if (remaining.length) {
        const message = `已移入回收站 ${gone.size} 封，余下 ${remaining.length} 封未确认。请刷新核查。`;
        setConfirmDelete({ key, ids: remaining, error: message });
        setOperationError(message);
      } else setConfirmDelete(null);
      setSearchMessages((rows) => rows?.filter((row) => !gone.has(row.id)));
      if (selected && gone.has(selected.id)) {
        request.current++;
        setSelection(undefined);
        setLoadingId("");
      }
      if (isSent)
        setSentMessages((previous) =>
          previous?.key === key
            ? { key, rows: previous.rows.filter((row) => !gone.has(row.id)) }
            : previous,
        );
      setSelectedIds((previous) => previous.filter((id) => !gone.has(id)));
    } catch (error) {
      if (mounted.current && accountRef.current === key) {
        const message = "移入回收站未完成。" + friendly(error);
        setConfirmDelete((current) =>
          current?.key === key ? { ...current, error: message } : current,
        );
        setOperationError(message);
      }
    } finally {
      setDeleting(false);
    }
  }
  async function markMany(ids: string[]) {
    const targets = [...new Set(ids)].filter((id) =>
      messages.some((mail) => mail.id === id && mail.unread),
    );
    if (
      folder === "sent" ||
      !targets.length ||
      bulkBusy ||
      !status.readStateSupported
    )
      return;
    const key = viewKey;
    setBulkBusy(true);
    try {
      // One batched label write instead of a provider round trip per mail.
      const result = await api.gmailSetUnreadMany(targets, false, accountKey);
      if (mounted.current && accountRef.current === key) {
        const done = new Set(result.ids);
        const remaining = targets.filter((id) => !done.has(id));
        setSelectedIds(remaining);
        setOperationError(
          remaining.length
            ? `还有 ${remaining.length} 封邮件未确认已读，请刷新核查。`
            : "",
        );
      }
    } catch (error) {
      failed("批量标记已读", error);
    } finally {
      if (mounted.current) setBulkBusy(false);
    }
  }
  function toggleSelection(id: string) {
    setSelectedIds((previous) =>
      previous.includes(id)
        ? previous.filter((value) => value !== id)
        : [...previous, id],
    );
  }
  function toggleSelectMode() {
    setSelectMode((active) => {
      if (active) setSelectedIds([]);
      return !active;
    });
  }
  async function translateSelected() {
    if (!selected || !translationKey || translatingKeys[translationKey]) return;
    const key = translationKey;
    const full = bodyCache.current.get(selected.id) || selected;
    const sourceSubject = full.subject;
    const sourceBody = full.body || full.snippet;
    const sourceHtmlBody = full.htmlBody || "";
    setTranslatingKeys((previous) => ({ ...previous, [key]: true }));
    try {
      const result = await api.translateReply(
        sourceSubject,
        sourceBody,
        "zh",
        full.htmlBody,
      );
      const entry: CachedMailTranslation = {
        ...result,
        sourceSubject,
        sourceBody,
        sourceHtmlBody,
      };
      rememberMailTranslation(key, entry);
      if (mounted.current) {
        setTranslations((previous) => ({
          ...previous,
          [key]: entry,
        }));
        if (selectedKeyRef.current === key) setShowOriginal(false);
      }
    } catch (error) {
      if (selectedKeyRef.current === key) failed("翻译邮件", error);
    } finally {
      if (mounted.current) {
        setTranslatingKeys((previous) => {
          const next = { ...previous };
          delete next[key];
          return next;
        });
      }
    }
  }
  async function reply(type: "reply" | "forward" = "reply") {
    if (!selected || !status.email || replyBusy) return;
    const key = viewKey,
      serial = request.current;
    setReplyBusy(true);
    try {
      const draft = await api.mailDraftAction({
        type,
        account: status.email,
        messageId: selected.id,
      });
      if (
        mounted.current &&
        accountRef.current === key &&
        request.current === serial
      )
        setComposer({ account: draft.account, draft });
    } catch (error) {
      failed("创建邮件草稿", error);
    } finally {
      if (mounted.current) setReplyBusy(false);
    }
  }
  const showingTranslation = !!selected && !!translation && !showOriginal;
  const mailboxAccounts = status.mailboxAccounts ?? [];
  const providerNames = {
    qq: "QQ",
    zoho: "Zoho",
    fastmail: "Fastmail",
    google: "Google",
  };
  const mailboxSwitcher =
    mailboxAccounts.length > 0 ? (
      <div
        className="mail-search-account"
        title={`角标统计该邮箱最近 ${recentMailboxLimit} 封收件中的未读邮件`}
      >
        <Select
          ariaLabel="切换已保存邮箱"
          value={
            mailboxVisible
              ? (mailboxAccounts.find((account) => account.active)?.id ?? "")
              : ""
          }
          disabled={switchingMailbox || deleting || !!confirmDelete}
          menuMinWidth={288}
          options={mailboxAccounts.map((account) => ({
            value: account.id,
            label: `${providerNames[account.provider]} · ${account.email}`,
            unreadCount: snapshot.unreadByAccount?.[account.id],
          }))}
          onChange={(accountId) => void switchMailbox(accountId)}
        />
      </div>
    ) : undefined;
  return (
    <div className="gmail-page">
      <header className="gmail-header">
        <div className="gmail-heading">
          <div
            className="gmail-folder-switch"
            role="group"
            aria-label="邮箱文件夹"
          >
            <button
              className={folder === "inbox" ? "active" : ""}
              aria-pressed={folder === "inbox"}
              onClick={() => openFolder("inbox")}
            >
              <Inbox size={14} />
              收件箱
            </button>
            <button
              className={folder === "sent" ? "active" : ""}
              aria-pressed={folder === "sent"}
              onClick={() => openFolder("sent")}
            >
              <Send size={14} />
              发件箱
            </button>
          </div>
        </div>
        {mailboxVisible && status.email && (
          <div className="gmail-header-actions">
            <button
              className="button primary"
              onClick={() => setComposer({ account: status.email! })}
            >
              <SquarePen size={14} />
              写邮件
            </button>
            <div
              className="gmail-quick-actions"
              role="toolbar"
              aria-label="邮箱操作"
            >
              <button
                type="button"
                className="icon-button gmail-quick-button"
                aria-label="草稿与发件记录"
                title="草稿与发件记录"
                onClick={() => setLibraryAccount(status.email)}
              >
                <Files size={16} />
              </button>
              <button
                className={`icon-button gmail-quick-button gmail-select-button ${selectMode ? "is-active" : ""}`}
                aria-label="批量选择"
                aria-pressed={selectMode}
                title={selectMode ? "退出批量选择" : "批量选择"}
                onClick={toggleSelectMode}
              >
                <ListChecks size={16} />
              </button>
              <button
                className="icon-button gmail-quick-button"
                aria-label="一键已读"
                disabled={
                  folder === "sent" ||
                  bulkBusy ||
                  !unreadCount ||
                  !status.readStateSupported
                }
                onClick={() =>
                  void markMany(
                    messages
                      .filter((mail) => mail.unread)
                      .map((mail) => mail.id),
                  )
                }
                title="将当前已加载的未读邮件全部标为已读"
              >
                <CheckCheck size={16} />
              </button>
              <button
                className="icon-button gmail-quick-button"
                aria-label={folder === "sent" ? "刷新发件箱" : "刷新收件箱"}
                disabled={folder === "sent" ? sentLoading : snapshot.syncing}
                onClick={refresh}
                title={folder === "sent" ? "刷新发件箱" : "刷新收件箱"}
              >
                <RefreshCw
                  size={16}
                  className={
                    (
                      folder === "sent"
                        ? sentLoading
                        : snapshot.syncing ||
                          switchingMailbox ||
                          status.flow === "authorizing"
                    )
                      ? "spin"
                      : ""
                  }
                />
              </button>
            </div>
          </div>
        )}
      </header>
      {(operationError ||
        statusError ||
        (currentMailbox && snapshot.error)) && (
        <div className="mail-operation-error" role="alert">
          <span>{operationError || statusError || snapshot.error}</span>
          {mailboxVisible && (
            <button type="button" className="text-button" onClick={refresh}>
              刷新核查
            </button>
          )}
          {!!operationError && (
            <button
              type="button"
              className="text-button"
              onClick={() => setOperationError("")}
            >
              关闭
            </button>
          )}
        </div>
      )}
      {!mailboxVisible && mailboxSwitcher && (
        <div className="gmail-disconnected-accounts">{mailboxSwitcher}</div>
      )}
      {mailboxVisible ? null : (
        <div className="gmail-disconnected">
          <GmailConnect />
        </div>
      )}
      {mailboxVisible && (
        <MailSearchPanel
          key={viewKey}
          context={accountKey}
          folder={folder}
          mailboxSwitcher={mailboxSwitcher}
          onResults={(messages) => {
            setSearchMessages(messages);
            setSelectedIds([]);
            setSelection(undefined);
          }}
        />
      )}
      {mailboxVisible && (
        <div className={`gmail-mailbox ${selected ? "has-selected" : ""}`}>
          <section
            className="gmail-list-panel"
            aria-label={folder === "sent" ? "发件邮件列表" : "收件邮件列表"}
          >
            <div
              className="gmail-list-toolbar"
              role="tablist"
              aria-label="筛选邮件"
            >
              {(
                [
                  { id: "all", label: "全部", count: messages.length },
                  { id: "unread", label: "未读", count: unreadCount },
                  {
                    id: "read",
                    label: "已读",
                    count: messages.length - unreadCount,
                  },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  className={
                    item.id === "unread" && unreadCount > 0 ? "has-unread" : ""
                  }
                  role="tab"
                  title={
                    item.id === "unread" ? "当前列表中的未读邮件" : undefined
                  }
                  aria-selected={filter === item.id}
                  onClick={() => setFilter(item.id)}
                >
                  {item.label}
                  <span>{item.count}</span>
                </button>
              ))}
            </div>
            {selectMode && (
              <div className="gmail-bulk-bar">
                <span>已选择 {selectedIds.length} 封</span>
                <span className="gmail-bulk-actions">
                  <button
                    className="text-button"
                    onClick={() =>
                      setSelectedIds(
                        rows.length &&
                          rows.every((row) => selectedIds.includes(row.id))
                          ? []
                          : rows.map((row) => row.id),
                      )
                    }
                  >
                    {rows.length &&
                    rows.every((row) => selectedIds.includes(row.id))
                      ? "取消全选"
                      : "全选"}
                  </button>
                  <button
                    className="text-button"
                    disabled={
                      !selectedIds.length ||
                      bulkBusy ||
                      !status.readStateSupported
                    }
                    onClick={() => void markMany(selectedIds)}
                  >
                    <CheckCheck size={13} />
                    批量已读
                  </button>
                  <button
                    className="text-button gmail-bulk-delete"
                    disabled={!selectedIds.length || bulkBusy || deleting}
                    onClick={() =>
                      setConfirmDelete({ key: viewKey, ids: [...selectedIds] })
                    }
                  >
                    <Trash2 size={13} />
                    批量删除
                  </button>
                  <button className="text-button" onClick={toggleSelectMode}>
                    完成
                  </button>
                </span>
              </div>
            )}
            <div
              className="gmail-list"
              aria-label={`最近 ${messages.length} 封${folder === "sent" ? "发件" : "收件"}邮件`}
              aria-busy={folder === "sent" ? sentLoading : snapshot.syncing}
            >
              {rows.length ? (
                rows.map((row) => (
                  <button
                    key={row.id}
                    className={`gmail-row ${selected?.id === row.id ? "selected" : ""} ${row.unread ? "unread" : ""} ${selectMode ? "selecting" : ""}`}
                    aria-pressed={
                      selectMode ? selectedIds.includes(row.id) : undefined
                    }
                    onClick={() =>
                      selectMode ? toggleSelection(row.id) : read(row)
                    }
                  >
                    {selectMode && (
                      <span className="gmail-row-select" aria-hidden="true">
                        <span
                          className={`gmail-check ${
                            selectedIds.includes(row.id) ? "is-checked" : ""
                          }`}
                        >
                          {selectedIds.includes(row.id) && <Check size={11} />}
                        </span>
                      </span>
                    )}
                    <span className="gmail-row-avatar-slot">
                      <SenderBadge from={row.from} />
                    </span>
                    <span className="gmail-row-body">
                      <span className="gmail-row-head">
                        <span className="gmail-row-from" title={row.from}>
                          {sender(row.from)}
                        </span>
                        <time
                          dateTime={row.date}
                          title={dateText(row.date, true)}
                        >
                          {dateText(row.date)}
                        </time>
                      </span>
                      <strong>{row.subject}</strong>
                      {row.snippet && (
                        <span className="gmail-row-snippet">{row.snippet}</span>
                      )}
                      <span className="gmail-row-foot">
                        <ReadBadge unread={row.unread} />
                        {folder === "inbox" &&
                          snapshot.updatingIds.includes(row.id) && (
                            <span className="gmail-label-pending">
                              <Loader2 size={11} className="spin" />
                              同步状态
                            </span>
                          )}
                      </span>
                    </span>
                  </button>
                ))
              ) : (
                <div className="empty">
                  <Inbox size={28} />
                  <p>
                    {folder === "sent"
                      ? sentLoading
                        ? "正在读取发件箱…"
                        : filter === "unread"
                          ? "暂无未读邮件"
                          : filter === "read"
                            ? "暂无已读邮件"
                            : "发件箱暂无邮件"
                      : switchingMailbox ||
                          status.flow === "authorizing" ||
                          (snapshot.syncing && !snapshot.lastSyncedAt)
                        ? "正在读取收件箱…"
                        : filter === "unread"
                          ? "暂无未读邮件"
                          : filter === "read"
                            ? "暂无已读邮件"
                            : "收件箱暂无邮件"}
                  </p>
                </div>
              )}
            </div>
            {searchMessages === undefined &&
              folder === "inbox" &&
              snapshot.hasMore && (
                <footer className="gmail-list-footer">
                  <span>已加载 {messages.length} 封</span>
                  <button
                    className="text-button gmail-load-more"
                    disabled={snapshot.syncing}
                    onClick={() => void loadMore()}
                  >
                    <ChevronDown
                      size={12}
                      className={snapshot.syncing ? "spin" : ""}
                    />
                    {snapshot.syncing ? "正在加载" : "加载更多"}
                  </button>
                </footer>
              )}
          </section>
          <article className="gmail-reader" aria-busy={!!loadingId}>
            {selected ? (
              <>
                <div className="gmail-reader-tools">
                  <button
                    className="text-button gmail-back"
                    onClick={() => {
                      request.current++;
                      setSelection(undefined);
                      setLoadingId("");
                    }}
                  >
                    <ArrowLeft size={14} />
                    返回列表
                  </button>
                  <ReadBadge unread={selectedUnread} />
                  <button
                    className="text-button gmail-delete-button"
                    disabled={!!loadingId}
                    title="移入此邮箱的回收站"
                    onClick={() =>
                      setConfirmDelete({
                        key: viewKey,
                        ids: [selected.id],
                        subject: selected.subject,
                      })
                    }
                  >
                    <Trash2 size={13} />
                    删除
                  </button>
                  {folder === "inbox" && (
                    <>
                      <button
                        className="text-button gmail-reader-translate"
                        disabled={
                          !!loadingId ||
                          translationBusy ||
                          (!selected.body && !selected.htmlBody)
                        }
                        onClick={() => void translateSelected()}
                      >
                        {translationBusy
                          ? "正在翻译…"
                          : translation
                            ? "重新翻译"
                            : "翻译成中文"}
                      </button>
                      {translation && !translationBusy && (
                        <button
                          type="button"
                          className="text-button gmail-reader-original"
                          aria-pressed={showOriginal}
                          onClick={() => setShowOriginal(!showOriginal)}
                        >
                          <Repeat size={13} />
                          {showOriginal ? "查看译文" : "查看原文"}
                        </button>
                      )}
                      <button
                        className="text-button gmail-reader-reply"
                        disabled={!!loadingId || replyBusy}
                        onClick={() => void reply()}
                      >
                        {replyBusy ? (
                          <Loader2 size={13} className="spin" />
                        ) : (
                          <Reply size={13} />
                        )}
                        回复
                      </button>
                      <button
                        className="text-button"
                        disabled={!!loadingId || replyBusy}
                        onClick={() => void reply("forward")}
                      >
                        转发正文
                      </button>
                      {folder === "inbox" &&
                        status.email &&
                        customers.length > 0 && (
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => {
                              setLinkQuery("");
                              setLinkMail({
                                account: status.email!,
                                messageId: selected.id,
                              });
                            }}
                          >
                            {linkedMailId === selected.id
                              ? "已关联 · 更改客户"
                              : "关联客户"}
                          </button>
                        )}
                      <button
                        className="text-button gmail-mark-button"
                        disabled={
                          !status.readStateSupported || marking || !!loadingId
                        }
                        title={
                          status.readStateSupported
                            ? "同步修改 Gmail 已读状态"
                            : "当前插件未开放已读状态修改"
                        }
                        onClick={toggleRead}
                      >
                        {marking ? (
                          <>
                            <Loader2 size={13} className="spin" />
                            正在同步状态
                          </>
                        ) : selectedUnread ? (
                          <>
                            <MailOpen size={13} />
                            标为已读
                          </>
                        ) : (
                          <>
                            <Mail size={13} />
                            标为未读
                          </>
                        )}
                      </button>
                    </>
                  )}
                </div>
                <div className="gmail-reader-scroll">
                  <div className="gmail-message-content">
                    <h2>
                      {showingTranslation
                        ? translation!.subject
                        : selected.subject}
                    </h2>
                    <div className="gmail-reader-meta">
                      <strong>{sender(selected.from)}</strong>
                      <span>{address(selected.from)}</span>
                      <time dateTime={selected.date}>
                        {dateText(selected.date, true)}
                      </time>
                    </div>
                    {loadingId === selected.id ? (
                      <div className="gmail-body-loading" role="status">
                        <Loader2 size={18} className="spin" />
                        正在读取正文…
                      </div>
                    ) : showingTranslation ? (
                      translation!.htmlBody ? (
                        <MailHtml
                          loadRemoteImages
                          key={JSON.stringify([
                            accountKey,
                            selected.id,
                            selected.messageId,
                          ])}
                          html={translation!.htmlBody}
                        />
                      ) : (
                        <div className="gmail-message-text gmail-translation-text">
                          <LinkifiedText
                            text={cleanMailTemplateMarkers(translation!.body)}
                          />
                        </div>
                      )
                    ) : selected.htmlBody ? (
                      <MailHtml
                        loadRemoteImages
                        key={JSON.stringify([
                          accountKey,
                          selected.id,
                          selected.messageId,
                        ])}
                        html={selected.htmlBody}
                      />
                    ) : (
                      <div className="gmail-message-text">
                        {selected.body === undefined ? (
                          "正文尚未加载，请重新选择邮件重试。"
                        ) : (
                          <LinkifiedText
                            text={
                              cleanMailTemplateMarkers(selected.body) ||
                              "这封邮件没有可显示的邮件正文。"
                            }
                          />
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="empty gmail-reader-empty">
                <MailOpen size={30} />
              </div>
            )}
          </article>
        </div>
      )}
      {libraryAccount && libraryAccount === status.email && (
        <Suspense fallback={<div role="status">正在打开草稿…</div>}>
          <DraftLibrary
            account={libraryAccount}
            close={() => setLibraryAccount(undefined)}
            openDraft={(draft) => {
              setLibraryAccount(undefined);
              setComposer({ account: libraryAccount, draft });
            }}
          />
        </Suspense>
      )}
      {composer && composer.account === status.email && (
        <Suspense fallback={<div role="status">正在打开写邮件…</div>}>
          <MailComposer
            key={composer.draft?.id || "new"}
            account={composer.account}
            initial={composer.draft}
            close={() => setComposer(null)}
          />
        </Suspense>
      )}
      {linkMail && (
        <Dialog
          title="关联客户"
          close={() => {
            if (!linking) setLinkMail(undefined);
          }}
        >
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              const customerId = String(
                new FormData(event.currentTarget).get("customerId") || "",
              );
              if (!customerId || linking) return;
              setLinking(true);
              try {
                await api.linkCustomerMail({ ...linkMail, customerId });
                setLinkedMailId(linkMail.messageId);
                setLinkMail(undefined);
              } catch (error) {
                setLinkMail(undefined);
                failed("关联客户", error);
              } finally {
                setLinking(false);
              }
            }}
          >
            <label>
              搜索客户
              <input
                value={linkQuery}
                onChange={(event) => setLinkQuery(event.target.value)}
              />
            </label>
            <label>
              客户
              <select
                name="customerId"
                required
                key={linkQuery}
                defaultValue=""
              >
                <option value="" disabled>
                  请选择
                </option>
                {customers
                  .filter((customer) =>
                    `${customer.name} ${customer.email}`
                      .toLowerCase()
                      .includes(linkQuery.trim().toLowerCase()),
                  )
                  .map((customer) => (
                    <option key={customer.id} value={customer.id}>
                      {customer.name || customer.email}
                      {customer.name && customer.email
                        ? ` · ${customer.email}`
                        : ""}
                    </option>
                  ))}
              </select>
            </label>
            <div className="dialog-footer">
              <button className="button primary" disabled={linking}>
                确认关联
              </button>
            </div>
          </form>
        </Dialog>
      )}
      {confirmDelete && confirmDelete.key === viewKey && !switchingMailbox && (
        <Dialog
          title={
            confirmDelete.ids.length > 1
              ? `删除 ${confirmDelete.ids.length} 封邮件`
              : "删除邮件"
          }
          close={() => !deleting && setConfirmDelete(null)}
          className="mail-delete-dialog"
        >
          <p className="confirm-copy">
            将邮件移入{" "}
            {status.provider ? providerNames[status.provider] : "当前邮箱"}（
            {status.email}）的回收站。保留时间由邮箱服务商和账户设置决定。
            {status.provider !== "google" &&
              "如果服务器不支持安全移动，将中止操作。"}
          </p>
          {confirmDelete.error ? (
            <p className="warning" role="alert">
              {confirmDelete.error}
            </p>
          ) : confirmDelete.ids.length > 1 ? (
            <p className="delete-subject">
              已选择 {confirmDelete.ids.length} 封邮件
            </p>
          ) : (
            <p className="delete-subject">
              {confirmDelete.subject || selected?.subject || "（无主题）"}
            </p>
          )}
          <div className="dialog-footer">
            <button
              type="button"
              className="button"
              disabled={deleting}
              onClick={() => setConfirmDelete(null)}
            >
              取消
            </button>
            <button
              type="button"
              className={
                confirmDelete.error ? "button primary" : "button danger"
              }
              disabled={deleting || !confirmDelete.ids.length}
              onClick={() => {
                if (confirmDelete.error) {
                  setConfirmDelete(null);
                  void refresh();
                } else void deleteSelected(confirmDelete.ids);
              }}
            >
              {confirmDelete.error
                ? "刷新核查"
                : deleting
                  ? "正在删除…"
                  : confirmDelete.ids.length > 1
                    ? `删除 ${confirmDelete.ids.length} 封`
                    : "删除"}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
