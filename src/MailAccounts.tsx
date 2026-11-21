import { useState } from "react";
import { Mail, Plus, ArrowLeft } from "lucide-react";
import type { MailAccount, Settings } from "../shared/domain";
import {
  defaultMailAccountColor,
  MAIL_ACCOUNT_COLORS,
  mailAccount,
  savedMailAccounts,
} from "../shared/mail-accounts";
import { GmailConnect } from "./Gmail";
import { Dialog } from "./Dialog";
import { MailAccountRow } from "./MailAccountRow";
import { api } from "./bridge";
import "./mail-accounts.css";

type Kind = "qq" | "zoho" | "codex" | "google" | "smtp" | "fastmail";
const providerIcons = {
  qq: new URL("./assets/mail-providers/qq-mail.png", import.meta.url).href,
  fastmail: new URL("./assets/mail-providers/fastmail.svg", import.meta.url)
    .href,
  codex: new URL("./assets/mail-providers/openai.svg", import.meta.url).href,
  google: new URL("./assets/mail-providers/gmail.png", import.meta.url).href,
};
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
        : settings.smtpHost === "smtp.zoho.com" ||
            settings.smtpHost === "smtppro.zoho.com"
          ? "zoho"
          : settings.smtpHost === "smtp.fastmail.com"
            ? "fastmail"
            : "qq",
  );
  const [editor, setEditor] = useState<MailAccount>();
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [deleting, setDeleting] = useState<MailAccount>();
  const [accountActionsTarget, setAccountActionsTarget] =
    useState<HTMLDivElement | null>(null);
  const accounts = savedMailAccounts(settings).filter((a) =>
    kind === "fastmail"
      ? a.smtpHost === "smtp.fastmail.com"
      : kind === "zoho"
        ? a.smtpHost === "smtp.zoho.com" || a.smtpHost === "smtppro.zoho.com"
        : a.kind === kind &&
          a.smtpHost !== "smtp.fastmail.com" &&
          a.smtpHost !== "smtp.zoho.com" &&
          a.smtpHost !== "smtppro.zoho.com",
  );
  const locked = busy || pending;
  const activeId =
    settings.mailTransport === "codex-gmail"
      ? "codex"
      : settings.mailTransport === "google-api"
        ? "google"
        : mailAccount(settings).id;
  const inboxAction = kind === "zoho" ? "connect-zoho" : "connect-qq";
  const inboxConnected =
    kind === "zoho"
      ? settings.inboxProvider === "zoho-imap"
      : settings.inboxProvider === "qq-imap";
  const supportsInbox = kind === "qq" || kind === "fastmail" || kind === "zoho";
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
              : kind === "zoho"
                ? "smtp.zoho.com"
                : "",
        smtpPort: 465,
        smtpSecure: true,
        smtpUser: "",
        smtpPasswordSet: false,
        color: MAIL_ACCOUNT_COLORS[accounts.length % MAIL_ACCOUNT_COLORS.length],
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
      const nextSettings = { ...settings, ...account };
      const nextAccountId = mailAccount(nextSettings).id;
      const nextAccounts = savedMailAccounts(settings).filter(
        (item) => item.id !== account.id && item.id !== nextAccountId,
      );
      nextAccounts.push({
        ...account,
        id: nextAccountId,
        color: account.color || defaultMailAccountColor(nextAccountId),
      });
      const saved = await save(
        {
          ...nextSettings,
          mailAccounts: nextAccounts,
          mailTransport: "smtp",
          inboxProvider: undefined,
        },
        undefined,
        secret,
      );
      if (!saved) return;
      setPassword("");
      setEditor(undefined);
      if (supportsInbox) await api.gmailAction({ type: inboxAction });
      setMessage(
        supportsInbox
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
  async function removeAccount(account: MailAccount) {
    setPending(true);
    setMessage("");
    try {
      await api.command({ type: "mail-account-delete", id: account.id });
      setDeleting(undefined);
      setMessage("邮箱账户已删除。");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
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
        <div
          className="mail-accounts-header-actions"
          ref={setAccountActionsTarget}
        >
          {supportsInbox && !editor && (
            <button
              type="button"
              className="button mail-add-account"
              disabled={locked}
              onClick={() => edit()}
            >
              <Plus size={14} />
              添加账户
            </button>
          )}
        </div>
      </header>
      <div className="mail-kind-tabs" role="tablist" aria-label="邮箱类型">
        {(
          [
            ["qq", "QQ 邮箱"],
            ["fastmail", "Fastmail"],
            ["zoho", "Zoho Mail"],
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
            {providerIcons[id as keyof typeof providerIcons] ? (
              <img
                className="mail-provider-mark"
                src={providerIcons[id as keyof typeof providerIcons]}
                alt=""
                width={26}
                height={26}
                draggable={false}
              />
            ) : (
              <Mail
                className="mail-provider-mark"
                size={26}
                aria-hidden="true"
              />
            )}
            <span>{label}</span>
          </button>
        ))}
      </div>
      {kind === "google" ? (
        <div className="mail-type-content">
          <GmailConnect
            key="google"
            provider="google"
            embedded
            headerActionsTarget={accountActionsTarget}
          />
        </div>
      ) : kind === "codex" ? (
        <div className="mail-type-content">
          <GmailConnect
            key="codex"
            provider="codex"
            embedded
            headerActionsTarget={accountActionsTarget}
          />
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
              : `添加${kind === "qq" ? " QQ 邮箱" : kind === "fastmail" ? " Fastmail" : kind === "zoho" ? " Zoho Mail" : " SMTP 账户"}`}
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
            <fieldset className="mail-account-color-field">
              <legend>账号颜色</legend>
              <div className="mail-account-color-options" role="radiogroup" aria-label="账号颜色">
                {MAIL_ACCOUNT_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    className={`mail-account-color-swatch${(editor.color || defaultMailAccountColor(editor.id || editor.smtpUser)) === color ? " selected" : ""}`}
                    style={{ backgroundColor: color }}
                    aria-label={`选择颜色 ${color}`}
                    aria-pressed={(editor.color || defaultMailAccountColor(editor.id || editor.smtpUser)) === color}
                    disabled={locked}
                    onClick={() => setEditor({ ...editor, color })}
                  />
                ))}
              </div>
            </fieldset>
            <label>
              {kind === "qq"
                ? "QQ 邮箱授权码"
                : kind === "fastmail" || kind === "zoho"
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
          {kind === "zoho" && (
            <div className="mail-guide">
              <strong>连接 Zoho Mail</strong>
              <ol>
                <li>
                  邮箱账号填写实际收发邮件的完整 Zoho 邮箱地址（如
                  tom@example.com），不要填写仅用于登录 Zoho 的 Google 邮箱。
                </li>
                <li>
                  获取应用专用密码：打开 Zoho 账号管理中心 → 安全性（Security）→
                  应用专用密码（App Passwords）→ Generate New Password，名称填写
                  IntelMail，将生成的密码填入上方“应用专用密码”，不要填写网页登录密码。
                </li>
                <li>
                  开启收件权限：回到 Zoho Mail 网页收件箱 → 右上角齿轮设置 →
                  左侧 Mail accounts（在 Send Mail As 下方）→ 选择邮箱账号 →
                  IMAP → 勾选 IMAP Access；若有 Save
                  按钮，请保存。这一步在邮箱设置中操作， 不是账号管理中心。
                </li>
                <li>
                  Auto-Expunge Emails 和 Include Archived emails 无需勾选。 如果
                  IMAP Access 不可用，请联系管理员确认 IMAP 权限及套餐支持。
                </li>
                <li>
                  点击下方“保存并使用此账户”，再进入 IntelMail 的“邮箱”页面；
                  若尚未连接，点击“连接 Zoho Mail”。“测试发信”只验证 SMTP，
                  不代表 IMAP 收件连接成功。
                </li>
              </ol>
              <a
                href="https://accounts.zoho.com/"
                target="_blank"
                rel="noreferrer"
              >
                打开 Zoho 账号管理中心
              </a>
              {" · "}
              <a href="https://mail.zoho.com/" target="_blank" rel="noreferrer">
                打开 Zoho Mail
              </a>
            </div>
          )}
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
              <MailAccountRow
                key={account.id}
                name={account.smtpUser}
                status={account.id === activeId ? "当前账号" : "已保存"}
                active={account.id === activeId}
                color={account.color || defaultMailAccountColor(account.id)}
              >
                <div className="gmail-actions">
                  {account.id === activeId ? (
                    <>
                      {supportsInbox && !inboxConnected && (
                        <button
                          type="button"
                          className="button primary"
                          disabled={locked}
                          onClick={() =>
                            void api
                              .gmailAction({ type: inboxAction })
                              .catch((error) =>
                                setMessage(
                                  error instanceof Error
                                    ? error.message
                                    : String(error),
                                ),
                              )
                          }
                        >
                          连接收件箱
                        </button>
                      )}
                      <button
                        type="button"
                        className="button"
                        disabled={locked}
                        onClick={() => void test()}
                      >
                        测试发信
                      </button>
                    </>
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
                  <button
                    type="button"
                    className="text-button danger"
                    disabled={locked}
                    onClick={() => setDeleting(account)}
                  >
                    删除
                  </button>
                </div>
              </MailAccountRow>
            ))
          ) : (
            <MailAccountRow
              name={
                kind === "fastmail"
                  ? "Fastmail"
                  : kind === "zoho"
                    ? "Zoho Mail"
                    : "QQ 邮箱"
              }
              status="未连接"
            >
              {null}
            </MailAccountRow>
          )}
        </div>
      )}
      {message && (
        <div role="status" className="mail-test-status">
          {message}
        </div>
      )}
      {deleting && (
        <Dialog title="删除邮箱账户" close={() => setDeleting(undefined)}>
          <div className="dialog-body">
            <p>删除 {deleting.smtpUser}？</p>
          </div>
          <footer className="dialog-actions">
            <button
              type="button"
              className="button"
              disabled={pending}
              onClick={() => setDeleting(undefined)}
            >
              取消
            </button>
            <button
              type="button"
              className="button danger"
              disabled={pending}
              onClick={() => void removeAccount(deleting)}
            >
              删除
            </button>
          </footer>
        </Dialog>
      )}
    </section>
  );
}
