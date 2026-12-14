import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import type { CustomerReply } from "../../../shared/workspace";
import { mailTimestamp } from "../../../shared/mail/gmail";
import { api } from "../../bridge";
import { LinkifiedText } from "../../components/LinkifiedText";

export function CustomerReplies({
  replies,
  sent = false,
  embedded = false,
  notify,
  onReply,
}: {
  replies: CustomerReply[];
  sent?: boolean;
  embedded?: boolean;
  notify: (message: string) => void;
  onReply: (reply: CustomerReply) => Promise<void>;
}) {
  const [open, setOpen] = useState<string | null>();
  const [bodies, setBodies] = useState<Record<string, string>>({});
  const [attachments, setAttachments] = useState<Record<string, string[]>>({});
  const [translations, setTranslations] = useState<
    Record<string, { subject: string; body: string }>
  >({});
  const [loading, setLoading] = useState("");
  const [translating, setTranslating] = useState("");
  const replyKey = (reply: CustomerReply) =>
    `${reply.account}:${reply.message.id}`;
  const selected =
    embedded || open === undefined
      ? replies[0]
      : replies.find((reply) => replyKey(reply) === open);
  const openKey = selected ? replyKey(selected) : null;
  const customerId = selected?.customerId;
  const account = selected?.account;
  const messageId = selected?.message.id;
  const bodyLoaded = openKey !== null && openKey in bodies;
  useEffect(() => {
    if (
      !openKey ||
      !customerId ||
      !account ||
      !messageId ||
      bodyLoaded ||
      selected?.message.body !== undefined
    )
      return;
    let active = true;
    setLoading(openKey);
    void api
      .readCustomerReply({ customerId, account, messageId })
      .then((full) => {
        if (active) {
          setBodies((previous) => ({
            ...previous,
            [openKey]: full.body || full.snippet,
          }));
          if (full.attachmentNames?.length)
            setAttachments((previous) => ({
              ...previous,
              [openKey]: full.attachmentNames!,
            }));
        }
      })
      .catch((e: unknown) => {
        if (active) notify(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (active) setLoading("");
      });
    return () => {
      active = false;
    };
  }, [
    account,
    bodyLoaded,
    customerId,
    messageId,
    notify,
    openKey,
    selected?.message.body,
  ]);
  return (
    <section className="customer-replies" aria-label="客户回复">
      {!embedded && (
        <div className="customer-replies-heading">
          <strong>客户回复</strong>
          <span>{replies.length} 条</span>
        </div>
      )}
      {!replies.length && (
        <div className="customer-replies-empty">
          {sent
            ? "暂未收到这位客户的回复。邮箱同步后，新回复会显示在这里。"
            : "邮件发送后，这里会显示客户的回复。"}
        </div>
      )}
      {replies.map((reply) => {
        const { account, message } = reply;
        const key = replyKey(reply);
        const timestamp = mailTimestamp(message.date);
        return (
          <article
            className={`customer-reply ${message.unread ? "unread" : ""}`}
            key={key}
          >
            {!embedded && (
              <button
                type="button"
                className="customer-reply-toggle"
                aria-expanded={openKey === key}
                onClick={() => setOpen(openKey === key ? null : key)}
              >
                <span>
                  <b>{message.subject || "无主题"}</b>
                  <small>回复至 {account}</small>
                  <small>
                    {timestamp
                      ? `${new Date(timestamp).toLocaleString()} · `
                      : ""}
                    {message.unread ? "未读" : "已读"}
                  </small>
                  {openKey !== key && (message.snippet || bodies[key]) && (
                    <small className="customer-reply-snippet">
                      {message.snippet || bodies[key]}
                    </small>
                  )}
                </span>
                <ChevronRight
                  size={14}
                  className={openKey === key ? "reply-open" : ""}
                />
              </button>
            )}
            {openKey === key && (
              <div className="customer-reply-body">
                {loading === key && !bodyLoaded ? (
                  "正在读取回复…"
                ) : (
                  <LinkifiedText
                    text={
                      translations[key]?.body ||
                      bodies[key] ||
                      message.body ||
                      message.snippet ||
                      "暂无可显示的正文"
                    }
                  />
                )}
                {!!(attachments[key] ?? message.attachmentNames)?.length && (
                  <p>
                    附件：
                    {(attachments[key] ?? message.attachmentNames)!.join("、")}
                  </p>
                )}
                <button
                  type="button"
                  className="text-button"
                  disabled={loading === key && !bodyLoaded}
                  onClick={() => void onReply(reply)}
                >
                  继续回复
                </button>
                <button
                  type="button"
                  className="text-button"
                  disabled={
                    translating === key ||
                    !(bodies[key] || message.body || message.snippet)
                  }
                  onClick={async () => {
                    setTranslating(key);
                    try {
                      const result = await api.translateReply(
                        message.subject,
                        bodies[key] || message.body || message.snippet,
                      );
                      setTranslations((previous) => ({
                        ...previous,
                        [key]: result,
                      }));
                    } catch (e) {
                      notify(e instanceof Error ? e.message : String(e));
                    } finally {
                      setTranslating("");
                    }
                  }}
                >
                  {translating === key
                    ? "正在翻译…"
                    : translations[key]
                      ? "重新翻译"
                      : "翻译成中文"}
                </button>
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
