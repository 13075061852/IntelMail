import { MailSearchPanel } from "./MailSearch";
import { Select } from "./Select";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
  Reply,
  CheckCheck,
  ExternalLink,
  Send,
  Trash2,
  Repeat,
  Plus,
  FileJson,
} from "lucide-react";
import { api, isDesktop } from "./bridge";
import { Dialog } from "./Dialog";

import { MailHtml } from "./MailHtml";
import { cleanMailTemplateMarkers } from "../shared/mail-template";
import { SenderBadge } from "./SenderBadge";
import { MailAccountRow } from "./MailAccountRow";
import { LinkifiedText } from "./LinkifiedText";
import type { MailDraft } from "../shared/outgoing";
import {
  emptyMailbox,
  recentMailboxLimit,
  type GmailStatus,
  type GmailAction,
  type InboxMessage,
  type MailboxSnapshot,
} from "../shared/gmail";
import "./gmail.css";
const friendly = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    "",
  );
const MailComposer = lazy(() => import("./MailComposer").then((m) => ({ default: m.MailComposer })));

export function useGmail() {
  const [status, setStatus] = useState<GmailStatus>({
    configured: false,
    connected: false,
    flow: "idle",
  });
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const reload = () => {
      void api
        .getGmail()
        .then((value) => {
          if (live) {
            setStatus((previous) => JSON.stringify(previous) === JSON.stringify(value) ? previous : value);
            setError("");
          }
        })
        .catch((e) => {
          if (live) setError(friendly(e));
        });
    };
    reload();
    const off = api.onChange(reload);
    const timer = setInterval(reload, 15_000);
    return () => {
      live = false;
      off();
      clearInterval(timer);
    };
  }, []);
  return { status, error };
}
export function useMailbox() {
  const [snapshot, setSnapshot] = useState(emptyMailbox);
  useEffect(() => {
    let live = true;
    const update = (value: typeof snapshot) => {
      if (live)
        setSnapshot((previous) =>
          value.revision >= previous.revision ? value : previous,
        );
    };
    const off = api.onMailbox(update);
    void api
      .getMailbox()
      .then(update)
      .catch(() => {});
    return () => {
      live = false;
      off();
    };
  }, []);
  return snapshot;
}
export function GmailConnect({
  provider,
  embedded = false,
  headerActionsTarget,
}: {
  provider?: "qq" | "zoho" | "google";
  embedded?: boolean;
  headerActionsTarget?: HTMLElement | null;
} = {}) {
  const { status, error: loadError } = useGmail();
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState<
    | { type: GmailAction["type"]; email?: string; title: string; body: string }
    | undefined
  >();
  async function action(type: GmailAction["type"], email?: string) {
    if (type === "disconnect-google-account" && email) {
      setConfirm({
        type,
        email,
        title: "断开 Google 账号",
        body: `断开 ${email}？本地保存的授权会被删除。`,
      });
      return;
    }
    if (type === "disconnect") {
      setConfirm({
        type,
        title: "断开邮箱",
        body: "断开后将暂停发送队列，不会删除邮箱中的邮件。",
      });
      return;
    }
    await performAction(type, email);
  }
  async function performAction(type: GmailAction["type"], email?: string) {
    setBusy(true);
    setMessage("");
    try {
      await api.gmailAction({ type, ...(email ? { email } : {}) });
      if (type === "verify")
        setMessage(
          status.provider === "qq"
            ? "QQ 邮箱连接正常，未发送邮件"
            : status.provider === "zoho"
              ? "Zoho Mail 连接正常，未发送邮件"
              : status.provider === "fastmail"
                ? "Fastmail 连接正常，未发送邮件"
                : "Google Gmail 连接正常，未发送邮件",
        );
    } catch (e) {
      setMessage(friendly(e));
    } finally {
      setBusy(false);
    }
  }
  const [credentialModal, setCredentialModal] = useState<"oauth" | "pubsub">();
  const [oauthClientId, setOauthClientId] = useState("");
  const [oauthClientSecret, setOauthClientSecret] = useState("");
  const [pubsubJson, setPubsubJson] = useState("");
  const [credentialError, setCredentialError] = useState("");
  function openCredentialModal(kind: "oauth" | "pubsub") {
    setCredentialError("");
    setOauthClientId("");
    setOauthClientSecret("");
    setPubsubJson("");
    setCredentialModal(kind);
  }
  async function importCredential(kind: "bundle" | "oauth" | "pubsub", text?: string) {
    setBusy(true);
    setMessage("");
    setCredentialError("");
    try {
      const result = await api.googleCredential(kind, text);
      if (!result.canceled) {
        setCredentialModal(undefined);
        setOauthClientId("");
        setOauthClientSecret("");
        setPubsubJson("");
        const imported = result.imported;
        if (imported?.oauth && imported?.pubsub) {
          setMessage("已导入全部 Google 配置（OAuth 登录 + 实时推送），现在可以添加账号了");
        } else if (imported?.oauth || kind === "oauth") {
          setMessage("已保存 Google OAuth 客户端凭据，可以添加账号了");
        } else {
          setMessage("已保存实时推送凭据");
        }
      }
    } catch (e) {
      const err = friendly(e);
      if (credentialModal) setCredentialError(err);
      else setMessage(err);
    } finally {
      setBusy(false);
    }
  }
  const pending = status.flow === "authorizing";
  const isQQ = provider
    ? provider === "qq"
    : status.provider === "qq" || status.provider === "fastmail";
  const isZoho =
    provider === "zoho" || (!provider && status.provider === "zoho");
  const isGoogle =
    provider === "google" || (!provider && !isQQ && !isZoho);
  const connected =
    status.connected &&
    (isGoogle
      ? status.provider === "google"
      : status.provider === "qq" ||
        status.provider === "fastmail" ||
        status.provider === "zoho");
  const providerName =
    status.provider === "fastmail" && isQQ
      ? "Fastmail"
      : isGoogle
        ? "Google Gmail API"
        : isZoho
          ? "Zoho Mail"
          : "QQ 邮箱";
  const googleAccounts = isGoogle ? (status.googleAccounts ?? []) : [];
  const noticeText = message || status.error || loadError;
  const notice = noticeText && (
    <div
      className={`mail-test-status ${
        status.error || loadError ? "error" : ""
      }`.trim()}
      role={status.error || loadError ? "alert" : "status"}
    >
      {noticeText}
    </div>
  );
  const credentialDialog = credentialModal && (
    <Dialog
      title={
        credentialModal === "oauth"
          ? "配置 Google OAuth 客户端"
          : "配置 Google Pub/Sub 实时推送"
      }
      close={() => setCredentialModal(undefined)}
    >
      <div className="dialog-body google-credential-form">
        {credentialModal === "oauth" ? (
          <>
            <p className="google-credential-hint">
              填写 Google Cloud 控制台「API 和服务 → 凭据 → 桌面应用 OAuth 客户端」中的 Client ID 与 Client Secret，或直接导入下载的 JSON 文件。凭据仅在本机加密保存。
            </p>
            <label className="google-credential-field">
              <span>Client ID</span>
              <input
                type="text"
                autoComplete="off"
                placeholder="例如：xxxx.apps.googleusercontent.com"
                value={oauthClientId}
                onChange={(e) => setOauthClientId(e.target.value)}
              />
            </label>
            <label className="google-credential-field">
              <span>Client Secret</span>
              <input
                type="password"
                autoComplete="off"
                placeholder="例如：GOCSPX-..."
                value={oauthClientSecret}
                onChange={(e) => setOauthClientSecret(e.target.value)}
              />
            </label>
          </>
        ) : (
          <>
            <p className="google-credential-hint">
              粘贴 Google Cloud 服务账号密钥 JSON 全文（需包含 project_id、client_email、private_key），或直接导入下载的 JSON 文件。不配置时收件箱仍会每分钟自动轮询。
            </p>
            <label className="google-credential-field">
              <span>服务账号密钥 JSON</span>
              <textarea
                rows={7}
                placeholder='{"type":"service_account","project_id":"...","client_email":"...","private_key":"-----BEGIN PRIVATE KEY-----..."}'
                value={pubsubJson}
                onChange={(e) => setPubsubJson(e.target.value)}
              />
            </label>
          </>
        )}
        {credentialError && (
          <div className="mail-test-status error" role="alert">
            {credentialError}
          </div>
        )}
      </div>
      <footer className="dialog-actions">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => void importCredential(credentialModal)}
        >
          <FileJson size={14} />
          从 JSON 文件导入
        </button>
        <button
          type="button"
          className="button primary"
          disabled={
            busy ||
            (credentialModal === "oauth"
              ? !oauthClientId.trim() || !oauthClientSecret.trim()
              : !pubsubJson.trim())
          }
          onClick={() => {
            if (credentialModal === "oauth") {
              void importCredential(
                "oauth",
                JSON.stringify({
                  client_id: oauthClientId.trim(),
                  client_secret: oauthClientSecret.trim(),
                }),
              );
            } else {
              void importCredential("pubsub", pubsubJson.trim());
            }
          }}
        >
          保存凭据
        </button>
      </footer>
    </Dialog>
  );
  const confirmDialog = confirm && (
    <Dialog title={confirm.title} close={() => setConfirm(undefined)}>
      <div className="dialog-body">
        <p>{confirm.body}</p>
      </div>
      <footer className="dialog-actions">
        <button
          type="button"
          className="button"
          onClick={() => setConfirm(undefined)}
        >
          取消
        </button>
        <button
          type="button"
          className="button danger"
          disabled={busy}
          onClick={() => {
            const next = confirm;
            setConfirm(undefined);
            void performAction(next.type, next.email);
          }}
        >
          断开
        </button>
      </footer>
    </Dialog>
  );
  const actions = (
    <div className="gmail-actions">
      {!embedded && !pending && isGoogle && !status.oauthConfigured && (
        <>
          <button
            type="button"
            className="button primary"
            disabled={busy || !isDesktop}
            onClick={() => void importCredential("bundle")}
          >
            <FileJson size={14} />
            一键导入 Google 配置文件
          </button>
          <button
            type="button"
            className="text-button"
            disabled={busy || !isDesktop}
            onClick={() => openCredentialModal("oauth")}
          >
            手动填写
          </button>
        </>
      )}
      {!embedded && !pending && isGoogle && status.oauthConfigured && (
        <button
          type="button"
          className="button primary"
          disabled={busy || !isDesktop}
          onClick={() => action("connect-google-account")}
        >
          <Plus size={14} />
          {embedded
            ? "添加账户"
            : googleAccounts.length
              ? "添加 Google 账号"
              : "添加 Google 账号并授权"}
        </button>
      )}
      {!embedded && !pending && !isGoogle && (
        <button
          type="button"
          className={`button ${connected ? "" : "primary"}`}
          disabled={busy || !isDesktop}
          onClick={() => action(isZoho ? "connect-zoho" : "connect-qq")}
        >
          {connected
            ? `重新连接 ${isZoho ? "Zoho Mail" : "QQ 邮箱"}`
            : isZoho
              ? "连接 Zoho Mail"
              : "连接 QQ 邮箱"}
        </button>
      )}
      {!status.connected && !provider && !pending && (
        <button
          type="button"
          className="button"
          disabled={busy || !isDesktop || pending}
          onClick={() =>
            action(isQQ || isZoho ? "connect-google-account" : "connect-qq")
          }
        >
          {isQQ || isZoho ? "连接 Google 账号" : "连接 QQ 邮箱"}
        </button>
      )}
      {pending && (
        <>
          <span className="gmail-pending">
            <Loader2 size={14} className="spin" />
            正在连接邮箱…
          </span>
          <button
            type="button"
            className="text-button"
            onClick={() => action("cancel")}
          >
            取消
          </button>
        </>
      )}
      {connected && !pending && (
        <>
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => action("verify")}
          >
            测试连接
          </button>
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => action("disconnect")}
          >
            断开连接
          </button>
        </>
      )}
      {busy && !pending && (
        <Loader2 size={14} className="spin" aria-label="正在处理" />
      )}
    </div>
  );
  const pushNote = isGoogle && (
    <p className="google-setup-note">
      {status.oauthConfigured ? (
        <>
          {status.pushConfigured
            ? "已配置 OAuth 与实时推送。"
            : !embedded
              ? "未配置实时推送，收件箱每分钟同步一次。"
              : "已配置 OAuth，未配置实时推送。"}
          <button
            type="button"
            className="text-button"
            disabled={busy || !isDesktop}
            onClick={() => void importCredential("bundle")}
          >
            重新导入配置文件
          </button>
          {!status.pushConfigured && (
            <button
              type="button"
              className="text-button"
              disabled={busy || !isDesktop}
              onClick={() => openCredentialModal("pubsub")}
            >
              手动配置推送
            </button>
          )}
        </>
      ) : (
        <>
          尚未导入 Google 配置文件（导入一次即可同时开启 OAuth 登录与实时推送）。
          <button
            type="button"
            className="text-button"
            disabled={busy || !isDesktop}
            onClick={() => openCredentialModal("oauth")}
          >
            手动填写
          </button>
        </>
      )}
    </p>
  );
  const googleCards = isGoogle && (
    <div className="google-account-stack" aria-label="Google 邮箱账号">
      {googleAccounts.map((account) => (
        <MailAccountRow
          key={account.email}
          name={account.email}
          status={account.active ? "当前账号" : "已保存"}
          active={account.active}
        >
          <div className="google-account-actions">
            {account.active ? (
              <>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => action("verify")}
                >
                  测试连接
                </button>
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() =>
                    action("disconnect-google-account", account.email)
                  }
                >
                  断开账号
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => action("switch-google-account", account.email)}
                >
                  切换使用
                </button>
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() =>
                    action("disconnect-google-account", account.email)
                  }
                >
                  断开账号
                </button>
              </>
            )}
          </div>
        </MailAccountRow>
      ))}
      {!embedded && !!googleAccounts.length && (
        <div className="google-account-add">
          {status.oauthConfigured ? (
            <button
              type="button"
              className={embedded ? "button" : "button primary"}
              disabled={busy || !isDesktop}
              onClick={() => action("connect-google-account")}
            >
              <Plus size={14} /> {embedded ? "添加账户" : "添加 Google 账号"}
            </button>
          ) : (
            <button
              type="button"
              className="button primary"
              disabled={busy || !isDesktop}
              onClick={() => void importCredential("bundle")}
            >
              <FileJson size={14} /> 一键导入 Google 配置文件
            </button>
          )}
        </div>
      )}
      {!!googleAccounts.length && pushNote}
    </div>
  );
  const headerAction =
    embedded && headerActionsTarget
      ? createPortal(
          <button
            type="button"
            className="button mail-add-account"
            disabled={busy || pending || !isDesktop}
            onClick={() => {
              if (isGoogle && !status.oauthConfigured)
                void importCredential("bundle");
              else
                void action(
                  isGoogle
                    ? "connect-google-account"
                    : isZoho
                      ? "connect-zoho"
                      : "connect-qq",
                );
            }}
          >
            <Plus size={14} />
            {pending
              ? "正在连接…"
              : isGoogle && !status.oauthConfigured
                ? "导入配置文件"
                : !isGoogle && connected
                  ? "重新连接"
                  : "添加账户"}
          </button>,
          headerActionsTarget,
        )
      : null;
  if (embedded && isGoogle)
    return (
      <section className="google-account-panel">
        {headerAction}
        {googleCards}

        {!googleAccounts.length && (
          <>
            <MailAccountRow name="Google Gmail API" status="未连接">
              {actions}
            </MailAccountRow>
            {pushNote}
          </>
        )}
        {notice}
        {credentialDialog}
        {confirmDialog}
      </section>
    );
  if (embedded)
    return (
      <section className="mail-connection-panel">
        {headerAction}
        <MailAccountRow
          name={connected && status.email ? status.email : providerName}
          status={connected ? "当前账号" : "未连接"}
          active={connected}
        >
          {actions}
        </MailAccountRow>
        {notice}
        {confirmDialog}
      </section>
    );
  return (
    <section
      className={`settings-section gmail-connect ${connected ? "" : "is-disconnected"}`.trim()}
    >
      <div className="section-title">
        <Mail size={18} />
        <h2>
          {isGoogle
            ? "Google Gmail API"
            : provider === "qq"
              ? "连接状态"
              : isQQ
                ? "QQ 邮箱"
                : "邮箱连接"}
        </h2>
        <span className={`gmail-connection ${connected ? "connected" : ""}`}>
          {connected ? `已连接 · ${providerName}` : "未连接"}
        </span>
      </div>
      {!connected && (
        <div className="gmail-connect-intro">
          <span className="gmail-connect-icon" aria-hidden="true">
            <MailOpen size={20} />
          </span>
          <div>
            <strong>连接后开始管理邮件</strong>
            <p>同步收件箱、查看往来记录，并使用此账号发送开发信。</p>
          </div>
        </div>
      )}
      {status.email && (!provider || connected) && (
        <p className="gmail-account">
          <Mail size={14} aria-hidden="true" />
          <span>{status.email}</span>
          {!connected && <small>待连接</small>}
        </p>
      )}
      {isGoogle ? googleCards : null}
      {!isGoogle && actions}
      {notice}
      {credentialDialog}
      {confirmDialog}
      {!isDesktop && (
        <p className="gmail-hint">
          浏览器预览不会读取真实邮箱，请打开 IntelMail 桌面端。
        </p>
      )}
      {isDesktop && isQQ && status.provider !== "fastmail" && (
        <p className="gmail-hint">
          QQ 邮箱使用下方保存的账号和授权码；请先在 QQ 邮箱网页开启 IMAP 服务。
        </p>
      )}
      <details
        className="qq-setup"
        hidden={!!provider || !isQQ}
        open={!provider && isQQ}
      >
        <summary>QQ 邮箱接入说明</summary>
        <ol>
          <li>
            打开
            <a href="https://mail.qq.com/" target="_blank" rel="noreferrer">
              QQ 邮箱网页版 <ExternalLink size={12} aria-hidden="true" />
            </a>
            ，登录后进入“设置 → 账户”。
          </li>
          <li>在“POP3/IMAP/SMTP服务”中开启 IMAP/SMTP 服务。</li>
          <li>
            按页面提示生成“授权码”，将授权码填入下方“密码 / 授权码”，不要填写 QQ
            登录密码。
          </li>
          <li>
            点击“QQ 邮箱预设”，填写完整邮箱地址，保存设置后点击“连接 QQ 邮箱”。
          </li>
        </ol>
        <div className="qq-setup-links">
          <span>收件箱：imap.qq.com:993 · SSL</span>
          <span>发信：smtp.qq.com:465 · SSL</span>
          <a
            href="https://service.mail.qq.com/"
            target="_blank"
            rel="noreferrer"
          >
            打开 QQ 邮箱帮助 <ExternalLink size={12} aria-hidden="true" />
          </a>
        </div>
      </details>
    </section>
  );
}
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

export function GmailInbox({ snapshot, customers = [] }: { snapshot: MailboxSnapshot; customers?: { id: string; name: string; email: string }[] }) {
  const { status } = useGmail();
  const [composer, setComposer] = useState<{
    account: string;
    draft?: MailDraft;
  } | null>(null);
  const [replyBusy, setReplyBusy] = useState(false);
  const [linkMail, setLinkMail] = useState<{ account: string; messageId: string }>();
  const [linkQuery, setLinkQuery] = useState("");
  const [linking, setLinking] = useState(false);
  const [linkedMailId, setLinkedMailId] = useState("");
  const [selection, setSelection] = useState<{
    key: string;
    mail: InboxMessage;
  }>();
  const [loadingId, setLoadingId] = useState(""),
    [translations, setTranslations] = useState<Record<string, CachedMailTranslation>>(() =>
      Object.fromEntries(cachedMailTranslations),
    ),
    [translatingKeys, setTranslatingKeys] = useState<Record<string, boolean>>({}),
    [showOriginal, setShowOriginal] = useState(false),
    [confirmDelete, setConfirmDelete] = useState<{
      ids: string[];
      subject?: string;
    } | null>(null),
    [deleting, setDeleting] = useState(false),
    [selectedIds, setSelectedIds] = useState<string[]>([]),
    [selectMode, setSelectMode] = useState(false),
    [bulkBusy, setBulkBusy] = useState(false),
    [filter, setFilter] = useState<"all" | "unread" | "read">("all"),
    [folder, setFolder] = useState<"inbox" | "sent">("inbox"),
    [sentMessages, setSentMessages] = useState<{ key: string; rows: InboxMessage[] }>(),
    [sentLoading, setSentLoading] = useState(false);
  const [searchMessages, setSearchMessages] = useState<InboxMessage[]>();
  const [switchingMailbox, setSwitchingMailbox] = useState(false);
  const sentRequest = useRef(0);
  const request = useRef(0),
    mounted = useRef(true),
    bodyCache = useRef(new Map<string, InboxMessage>()),
    restoredEntry = useRef(""),
    restoreRequested = useRef("");
  const accountKey = `${status.email || ""}:${status.connectionRevision || 0}`;
  const mailboxVisible =
    status.connected ||
    switchingMailbox ||
    (status.flow === "authorizing" && !!status.email);
  useEffect(() => {
    if (snapshot.account !== status.email || !snapshot.searchReadStates) return;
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
  const messages =
    searchMessages ??
    (mailboxVisible && folder === "sent"
      ? (sentMessages?.key === viewKey ? sentMessages.rows : [])
      : snapshot.account === status.email && mailboxVisible
        ? snapshot.messages
        : []);
  const selected =
    selection?.key === viewKey && mailboxVisible ? selection.mail : undefined;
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
  const savedTranslation = translationKey ? translations[translationKey] : undefined;
  const translation =
    savedTranslation &&
    selectedSource &&
    savedTranslation.sourceSubject === selectedSource.subject &&
    savedTranslation.sourceBody === (selectedSource.body || selectedSource.snippet) &&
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
    const current = () => mounted.current && sentRequest.current === serial && accountRef.current === key;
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
    } catch {
      // Keep cached sent list without showing top-level banners.
    } finally {
      if (current()) setSentLoading(false);
    }
  }
  useEffect(() => {
    if (folder === "sent" && status.connected && !switchingMailbox)
      void loadSent(viewKey, true);
    return () => { sentRequest.current++; };
  }, [folder, status.connected, switchingMailbox, viewKey]);

  async function refresh() {
    if (folder === "sent") {
      await loadSent(viewKey);
      return;
    }
    try {
      await api.syncMailbox();
    } catch {
      // Silently ignore refresh failure; cached mail stays visible.
    }
  }
  async function loadMore() {
    if (folder === "sent") return;
    try {
      await api.loadMoreMail();
    } catch {
      // Silently ignore load-more failure.
    }
  }
  async function switchMailbox(accountId: string) {
    if (!accountId || switchingMailbox) return;
    if (mailboxAccounts.find((account) => account.active)?.id === accountId) return;
    setSwitchingMailbox(true);
    try {
      await api.gmailAction({ type: "switch-mailbox", accountId });
    } catch {
      // Silently ignore switch failure in mailbox top area.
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
    const cached = bodyCache.current.get(row.id);
    // Display cached content immediately, but still confirm a read when
    // the user opens a message that has since been marked unread.
    setSelection({ key, mail: cached ? merge(cached) : row });
    setShowOriginal(false);
    if (cached && (!row.unread || !status.readStateSupported || folder === "sent")) {
      setLoadingId("");
      return;
    }
    setLoadingId(cached ? "" : row.id);
    try {
      const mail = await api.gmailRead(row.id);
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
    } catch {
      // Keep list/cached selection without rendering a top banner.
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
      const result = await api.gmailSetUnread(id, !selectedUnread);
      if (mounted.current && accountRef.current === key)
        setSelection((previous) =>
          previous?.mail.id === id
            ? { ...previous, mail: { ...previous.mail, unread: result.unread } }
            : previous,
        );
    } catch {
      // Keep UI clean without top error banner.
    }
  }
  async function deleteSelected(ids = selected ? [selected.id] : []) {
    const key = viewKey;
    if (!ids.length) return;
    const isSent = folder === "sent",
      gone = new Set(ids);
    setDeleting(true);
    try {
      await api.gmailDeleteMany(ids);
      if (!mounted.current || accountRef.current !== key) return;
      setSearchMessages((rows) => rows?.filter((row) => !gone.has(row.id)));
      if (selected && gone.has(selected.id)) setSelection(undefined);
      if (isSent)
        setSentMessages((previous) => previous?.key === key
          ? { key, rows: previous.rows.filter((row) => !gone.has(row.id)) }
          : previous);
      setSelectedIds((previous) => previous.filter((id) => !gone.has(id)));
    } catch {
      // Keep UI clean without top error banner.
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
      await api.gmailSetUnreadMany(targets, false);
      if (mounted.current && accountRef.current === key) setSelectedIds([]);
    } catch {
      // Keep UI clean without top error banner.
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
    } catch {
      // Keep UI clean without top error banner.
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
    } catch {
      // Keep UI clean without top error banner.
    } finally {
      if (mounted.current) setReplyBusy(false);
    }
  }
  const showingTranslation = !!selected && !!translation && !showOriginal;
  const mailboxAccounts = status.mailboxAccounts ?? [];
  const providerNames = {
    qq: "QQ", zoho: "Zoho", fastmail: "Fastmail", google: "Google",
  };
  const mailboxSwitcher = mailboxAccounts.length > 0 ? (
    <div className="mail-search-account" title={`角标统计该邮箱最近 ${recentMailboxLimit} 封收件中的未读邮件`}>
      <Select
        ariaLabel="切换已保存邮箱"
        value={mailboxVisible ? mailboxAccounts.find((account) => account.active)?.id ?? "" : ""}
        disabled={switchingMailbox}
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
                    (folder === "sent"
                      ? sentLoading
                      : snapshot.syncing || switchingMailbox || status.flow === "authorizing")
                      ? "spin"
                      : ""
                  }
                />
              </button>
            </div>
          </div>
        )}
      </header>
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
                  title={item.id === "unread" ? "当前列表中的未读邮件" : undefined}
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
                    onClick={() => setConfirmDelete({ ids: [...selectedIds] })}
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
                    title={
                      status.provider === "qq"
                        ? "从 QQ 邮箱删除这封邮件"
                        : status.provider === "zoho"
                          ? "从 Zoho Mail 删除这封邮件"
                          : status.provider === "fastmail"
                            ? "从 Fastmail 删除这封邮件"
                            : "移入 Gmail 回收站"
                    }
                    onClick={() =>
                      setConfirmDelete({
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
                      {folder === "inbox" && status.email && customers.length > 0 && (
                        <button type="button" className="text-button" onClick={() => {
                          setLinkQuery("");
                          setLinkMail({ account: status.email!, messageId: selected.id });
                        }}>{linkedMailId === selected.id ? "已关联 · 更改客户" : "关联客户"}</button>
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
                        <MailHtml html={translation!.htmlBody} loadRemoteImages />
                      ) : (
                        <div className="gmail-message-text gmail-translation-text">
                          <LinkifiedText
                            text={cleanMailTemplateMarkers(translation!.body)}
                          />
                        </div>
                      )
                    ) : selected.htmlBody ? (
                      <MailHtml html={selected.htmlBody} loadRemoteImages />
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
        <Dialog title="关联客户" close={() => { if (!linking) setLinkMail(undefined); }}>
          <form onSubmit={async event => {
            event.preventDefault();
            const customerId = String(new FormData(event.currentTarget).get("customerId") || "");
            if (!customerId || linking) return;
            setLinking(true);
            try {
              await api.linkCustomerMail({ ...linkMail, customerId });
              setLinkedMailId(linkMail.messageId);
              setLinkMail(undefined);
            } catch { setLinkMail(undefined); }
            finally { setLinking(false); }
          }}>
            <label>搜索客户<input value={linkQuery} onChange={event => setLinkQuery(event.target.value)} /></label>
            <label>客户<select name="customerId" required key={linkQuery} defaultValue="">
              <option value="" disabled>请选择</option>
              {customers.filter(customer => `${customer.name} ${customer.email}`.toLowerCase().includes(linkQuery.trim().toLowerCase())).map(customer => (
                <option key={customer.id} value={customer.id}>{customer.name || customer.email}{customer.name && customer.email ? ` · ${customer.email}` : ""}</option>
              ))}
            </select></label>
            <div className="dialog-footer"><button className="button primary" disabled={linking}>确认关联</button></div>
          </form>
        </Dialog>
      )}
      {confirmDelete && (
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
            {status.provider === "qq"
              ? "邮件将从 QQ 邮箱中删除，删除后无法恢复。"
              : "邮件将移入 Gmail 回收站，可在 30 天内恢复。"}
          </p>
          {confirmDelete.ids.length > 1 ? (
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
              className="button danger"
              disabled={deleting || !confirmDelete.ids.length}
              onClick={() =>
                void deleteSelected(confirmDelete.ids).finally(() =>
                  setConfirmDelete(null),
                )
              }
            >
              {deleting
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
