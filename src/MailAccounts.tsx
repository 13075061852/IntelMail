import { useState } from "react";
import { Mail, Plus, ArrowLeft } from "lucide-react";
import type { MailAccount, Settings } from "../shared/domain";
import { mailAccount, savedMailAccounts } from "../shared/mail-accounts";
import { GmailConnect } from "./Gmail";
import { api } from "./bridge";
import "./mail-accounts.css";

type Kind = "qq" | "codex" | "google" | "smtp" | "fastmail";
export function MailAccounts({
  settings,
  save,
  busy,
}: {
  settings: Settings;
  save: (s: Settings, apiKey?: string, password?: string) => Promise<boolean>;
  busy: boolean;
}) {
  const [kind, setKind] = useState<Kind>(
    settings.mailTransport === "google-api"
      ? "google"
      : settings.mailTransport === "codex-gmail"
        ? "codex"
        : settings.smtpHost === "smtp.fastmail.com"
          ? "fastmail"
          : "qq",
  );
  const [editor, setEditor] = useState<MailAccount>();
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const accounts = savedMailAccounts(settings).filter((a) =>
    kind === "fastmail"
      ? a.smtpHost === "smtp.fastmail.com"
      : a.kind === kind && a.smtpHost !== "smtp.fastmail.com",
  );
  const locked = busy || pending;
  const activeId =
    settings.mailTransport === "codex-gmail"
      ? "codex"
      : settings.mailTransport === "google-api"
        ? "google"
        : mailAccount(settings).id;
  function edit(account?: MailAccount) {
    setPassword("");
    setMessage("");
    setEditor(
      account ?? {
        id: "",
        kind: kind === "qq" ? "qq" : "smtp",
        smtpHost:
          kind === "qq"
            ? "smtp.qq.com"
            : kind === "fastmail"
              ? "smtp.fastmail.com"
              : "",
        smtpPort: 465,
        smtpSecure: true,
        smtpUser: "",
        smtpPasswordSet: false,
      },
    );
  }
  async function activate(account: MailAccount, secret?: string) {
    setPending(true);
    setMessage("");
    try {
      if (
        !account.smtpUser.includes("@") ||
        !account.smtpHost ||
        !Number.isInteger(account.smtpPort) ||
        account.smtpPort < 1 ||
        account.smtpPort > 65535
      )
        throw new Error("请填写完整邮箱地址、服务器和有效端口。");
      if (!account.smtpPasswordSet && !secret)
        throw new Error("请输入该账号的密码或授权码。");
      const saved = await save(
        {
          ...settings,
          ...account,
          mailTransport: "smtp",
          inboxProvider: undefined,
        },
        undefined,
        secret,
      );
      if (!saved) return;
      setPassword("");
      setEditor(undefined);
      if (account.kind === "qq" || account.smtpHost === "smtp.fastmail.com")
        await api.gmailAction({ type: "connect-qq" });
      setMessage(
        account.kind === "qq" || account.smtpHost === "smtp.fastmail.com"
          ? "已切换并连接邮箱，发送队列保持暂停。"
          : "已切换发件账号，发送队列保持暂停。SMTP 账号仅支持发信。",
      );
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setPending(false);
    }
  }
  async function test() {
    setPending(true);
    setMessage("");
    try {
      await api.testMail();
      setMessage("SMTP 连接测试成功，未发送邮件。");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="settings-section mail-accounts">
      <header className="mail-accounts-heading">
        <div>
          <h2>
            <Mail size={18} />
            邮箱账户
          </h2>
        </div>
      </header>
      <div className="mail-kind-tabs" role="tablist" aria-label="邮箱类型">
        {(
          [
            ["qq", "QQ 邮箱"],
            ["fastmail", "Fastmail"],
            ["codex", "Codex Gmail"],
            ["google", "Google Gmail API"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={kind === id}
            disabled={locked}
            onClick={() => {
              setKind(id);
              setEditor(undefined);
              setPassword("");
              setMessage("");
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {kind === "google" ? (
        <div className="mail-type-content">
          <GmailConnect provider="google" embedded />
        </div>
      ) : kind === "codex" ? (
        <div className="mail-type-content">
          <GmailConnect provider="codex" embedded />
        </div>
      ) : editor ? (
        <div
          className="mail-account-editor"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing)
              e.preventDefault();
          }}
        >
          <button
            type="button"
            className="text-button"
            disabled={locked}
            onClick={() => {
              setEditor(undefined);
              setPassword("");
            }}
          >
            <ArrowLeft size={14} />
            返回账户列表
          </button>
          <h3>
            {editor.id
              ? "编辑账户"
              : `添加${kind === "qq" ? " QQ 邮箱" : kind === "fastmail" ? " Fastmail" : " SMTP 账户"}`}
          </h3>
          <div className="mail-account-fields">
            <label>
              邮箱账号
              <input
                type="email"
                aria-label="邮箱账号"
                autoComplete="off"
                value={editor.smtpUser}
                disabled={locked}
                onChange={(e) =>
                  setEditor({
                    ...editor,
                    smtpUser: e.target.value,
                    smtpPasswordSet: false,
                  })
                }
                placeholder="name@example.com"
              />
            </label>
            <label>
              {kind === "qq"
                ? "QQ 邮箱授权码"
                : kind === "fastmail"
                  ? "应用专用密码"
                  : "密码 / 授权码"}
              <input
                type="password"
                aria-label="密码 / 授权码"
                autoComplete="new-password"
                value={password}
                disabled={locked}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={
                  editor.smtpPasswordSet
                    ? "已加密保存 · 留空保留"
                    : "请输入此账号的授权码"
                }
              />
            </label>
            {kind === "smtp" && (
              <>
                <label>
                  SMTP 主机
                  <input
                    value={editor.smtpHost}
                    disabled={locked}
                    onChange={(e) =>
                      setEditor({
                        ...editor,
                        smtpHost: e.target.value,
                        smtpPasswordSet: false,
                      })
                    }
                    placeholder="smtp.example.com"
                  />
                </label>
                <label>
                  端口
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={editor.smtpPort}
                    disabled={locked}
                    onChange={(e) =>
                      setEditor({
                        ...editor,
                        smtpPort: Number(e.target.value),
                        smtpPasswordSet: false,
                      })
                    }
                  />
                </label>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    role="switch"
                    checked={editor.smtpSecure}
                    disabled={locked}
                    onChange={(e) =>
                      setEditor({
                        ...editor,
                        smtpSecure: e.target.checked,
                        smtpPasswordSet: false,
                      })
                    }
                  />
                  隐式 TLS
                </label>
              </>
            )}
          </div>
          {kind === "fastmail" && (
            <div className="mail-guide">
              <strong>获取 Fastmail 应用专用密码</strong>
              <ol>
                <li>
                  登录 Fastmail，打开 Settings → Privacy &amp; Security →
                  Connected apps &amp; API tokens → Manage app passwords and
                  access。
                </li>
                <li>
                  选择 New app password，命名为 IntelMail，允许访问
                  Mail（IMAP/POP/SMTP）。
                </li>
                <li>
                  将生成的密码填在上方，不要使用登录密码。邮箱账号填写 Fastmail
                  登录用户名，而不是别名。
                </li>
                <li>套餐需支持 IMAP/SMTP；Basic 套餐不支持第三方客户端。</li>
              </ol>
              <a
                href="https://app.fastmail.com/settings/security"
                target="_blank"
                rel="noreferrer"
              >
                打开 Fastmail 设置
              </a>
            </div>
          )}
          {kind === "qq" && (
            <div className="mail-guide">
              <strong>怎么获取 QQ 邮箱授权码</strong>
              <ol>
                <li>登录 QQ 邮箱网页版，进入“设置 → 账号”。</li>
                <li>找到“POP3/IMAP/SMTP 服务”，开启“IMAP/SMTP 服务”。</li>
                <li>按提示用手机发送短信完成验证。</li>
                <li>
                  复制页面生成的 16 位授权码填到上面（不是 QQ 登录密码）。
                </li>
              </ol>
              <div className="mail-guide-links">
                <a href="https://mail.qq.com" target="_blank" rel="noreferrer">
                  打开 QQ 邮箱
                </a>
                <a
                  href="https://service.mail.qq.com/detail/0/75"
                  target="_blank"
                  rel="noreferrer"
                >
                  授权码说明
                </a>
              </div>
            </div>
          )}
          <button
            type="button"
            className="button primary"
            disabled={locked}
            onClick={() => void activate(editor, password || undefined)}
          >
            {pending ? "正在保存并连接…" : "保存并使用此账户"}
          </button>
        </div>
      ) : (
        <div className="mail-account-list">
          {accounts.length ? (
            accounts.map((account) => (
              <div className="gmail-card mail-account-row" key={account.id}>
                <div className="gmail-card-head">
                  <div className="gmail-card-identity">
                    <span className="gmail-card-icon" aria-hidden="true">
                      <Mail size={16} />
                    </span>
                    <div className="gmail-card-text">
                      <strong>{account.smtpUser}</strong>
                      <span>
                        {account.smtpHost === "smtp.fastmail.com"
                          ? "Fastmail"
                          : account.kind === "qq"
                            ? "QQ 邮箱"
                            : "SMTP"}
                      </span>
                    </div>
                  </div>
                  {account.id === activeId && (
                    <span className="gmail-card-badge">当前使用</span>
                  )}
                </div>
                <div className="gmail-card-footer">
                  <div className="gmail-actions">
                    {account.id === activeId ? (
                      <button
                        type="button"
                        className="button"
                        disabled={locked}
                        onClick={() => void test()}
                      >
                        测试连接
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="button"
                        disabled={locked}
                        onClick={() => void activate(account)}
                      >
                        切换使用
                      </button>
                    )}
                    <button
                      type="button"
                      className="text-button"
                      disabled={locked}
                      onClick={() => edit(account)}
                    >
                      编辑
                    </button>
                  </div>
                </div>
              </div>
            ))
          ) : (
            <div className="mail-accounts-empty">
              <p>
                尚未保存
                {kind === "qq"
                  ? " QQ 邮箱"
                  : kind === "fastmail"
                    ? " Fastmail 账户"
                    : " SMTP 账户"}
              </p>
              <button
                className="button"
                type="button"
                disabled={locked}
                onClick={() => edit()}
              >
                添加第一个账户
              </button>
            </div>
          )}
        </div>
      )}
      {(kind === "qq" || kind === "smtp" || kind === "fastmail") &&
        !editor &&
        accounts.length > 0 && (
          <div className="mail-account-footer">
            <button
              type="button"
              className="button"
              disabled={locked}
              onClick={() => edit()}
            >
              <Plus size={14} />
              添加账户
            </button>
          </div>
        )}
      {message && (
        <div role="status" className="mail-test-status">
          {message}
        </div>
      )}
    </section>
  );
}
