import { useState } from "react";
import { createPortal } from "react-dom";
import {
  Mail,
  MailOpen,
  Loader2,
  ExternalLink,
  Plus,
  FileJson,
} from "lucide-react";
import { api, isDesktop } from "../../bridge";
import { Dialog } from "../../components/Dialog";
import { MailAccountRow } from "../settings/MailAccountRow";
import { type GmailAction } from "../../../shared/mail/gmail";
import { friendly, useGmail } from "./useMailbox";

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
  async function importCredential(
    kind: "bundle" | "oauth" | "pubsub",
    text?: string,
  ) {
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
          setMessage(
            "已导入全部 Google 配置（OAuth 登录 + 实时推送），现在可以添加账号了",
          );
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
  const isGoogle = provider === "google" || (!provider && !isQQ && !isZoho);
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
              填写 Google Cloud 控制台「API 和服务 → 凭据 → 桌面应用 OAuth
              客户端」中的 Client ID 与 Client Secret，或直接导入下载的 JSON
              文件。凭据仅在本机加密保存。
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
              粘贴 Google Cloud 服务账号密钥 JSON 全文（需包含
              project_id、client_email、private_key），或直接导入下载的 JSON
              文件。不配置时收件箱仍会每分钟自动轮询。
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
          <FileJson size={14} />从 JSON 文件导入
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
          尚未导入 Google 配置文件（导入一次即可同时开启 OAuth
          登录与实时推送）。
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
