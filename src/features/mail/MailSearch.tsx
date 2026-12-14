import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Search, SlidersHorizontal, ChevronDown } from "lucide-react";
import { api } from "../../bridge";
import type { InboxMessage } from "../../../shared/mail/gmail";
import type { MailSearch, MailSearchResult } from "../../../shared/mail/search";

export function MailSearchPanel({
  folder,
  context,
  onResults,
  mailboxSwitcher,
}: {
  folder: "inbox" | "sent";
  context: string;
  onResults: (messages: InboxMessage[] | undefined) => void;
  /** Optional account control placed beside search without coupling search to a provider. */
  mailboxSwitcher?: ReactNode;
}) {
  const [result, setResult] = useState<MailSearchResult>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const request = useRef<MailSearch | undefined>(undefined);
  const form = useRef<HTMLFormElement>(null);
  const [expanded, setExpanded] = useState(false);
  const filtersId = useId();
  const epoch = useRef(0);
  useEffect(
    () => () => {
      epoch.current++;
    },
    [],
  );
  async function search(input: MailSearch, more = false) {
    const token = ++epoch.current;
    setBusy(true);
    setError("");
    request.current = input;
    try {
      const next = await api.searchMail(input, context);
      if (token !== epoch.current) return;
      const messages = more
        ? [
            ...new Map(
              [...(result?.messages ?? []), ...next.messages].map((m) => [
                m.id,
                m,
              ]),
            ).values(),
          ]
        : next.messages;
      setResult({ ...next, messages });
      onResults(messages);
    } catch (e) {
      if (token === epoch.current)
        setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (token === epoch.current) setBusy(false);
    }
  }
  return (
    <section className="mail-search-panel" aria-label="搜索邮件">
      <form
        ref={form}
        onSubmit={(e) => {
          e.preventDefault();
          const d = new FormData(e.currentTarget);
          void search({
            folder,
            text: String(d.get("text")),
            from: String(d.get("from")),
            to: String(d.get("to")),
            after: String(d.get("after")),
            before: String(d.get("before")),
          });
        }}
      >
        <div className="mail-search-bar">
          <div className="mail-search-keyword">
            <Search size={16} aria-hidden="true" />
            <input
              name="text"
              type="search"
              aria-label="邮件关键词"
              placeholder="搜索邮件"
              maxLength={300}
            />
          </div>
          {mailboxSwitcher}
          <button
            type="button"
            className={`button mail-search-toggle${expanded ? " is-active" : ""}`}
            aria-expanded={expanded}
            aria-controls={filtersId}
            onClick={() => setExpanded(!expanded)}
          >
            <SlidersHorizontal size={15} />
            筛选
            <ChevronDown size={14} />
          </button>
          <button className="button primary" disabled={busy}>
            {busy ? "搜索中…" : "搜索"}
          </button>
          {(result || error) && (
            <button
              type="button"
              className="text-button mail-search-reset"
              onClick={() => {
                epoch.current++;
                setBusy(false);
                setError("");
                setResult(undefined);
                request.current = undefined;
                form.current?.reset();
                onResults(undefined);
              }}
            >
              返回最近邮件
            </button>
          )}
        </div>
        <div className="mail-search-fields" id={filtersId} hidden={!expanded}>
          <label>
            发件人
            <input name="from" placeholder="邮箱或姓名" maxLength={320} />
          </label>
          <label>
            收件人
            <input name="to" placeholder="邮箱或姓名" maxLength={320} />
          </label>
          <label>
            起始日期
            <input name="after" type="date" />
          </label>
          <label>
            截止日期
            <input name="before" type="date" />
          </label>
        </div>
        {result && (
          <div className="mail-search-results" aria-live="polite">
            <span>{result.messages.length} 封</span>
            {result?.cursor && (
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() =>
                  void search(
                    { ...request.current!, cursor: result.cursor },
                    true,
                  )
                }
              >
                加载下一页
              </button>
            )}
          </div>
        )}
        {result?.limited && (
          <div className="warning">
            插件本次最多返回 200 封，请缩小日期范围继续查找。
          </div>
        )}
        {error && (
          <div className="warning" role="alert">
            {error}
          </div>
        )}
      </form>
    </section>
  );
}
