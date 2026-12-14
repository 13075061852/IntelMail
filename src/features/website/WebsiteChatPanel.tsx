/// <reference types="vite/client" />
import {
  Ellipsis,
  Globe,
  Loader2,
  MessageCircle,
  Pencil,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type {
  ChatConversation,
  ChatThreads,
  WebsiteAdminAction,
} from "../../../shared/website/admin";
import {
  chatReplyHistoryLimit,
  chatReplyLengthLimit,
} from "../../../shared/website/reply-assistant";
import {
  chatRegionBatchSize,
  chatRegionName,
  chatRegionSampleLimit,
} from "../../../shared/website/chat-regions";
import { api } from "../../bridge";
import { Dialog } from "../../components/Dialog";
import { websiteAdminError } from "./WebsiteAdminError";
import { WebsiteChatSnippets } from "./WebsiteChatSnippets";
import "./website-admin.css";

const sessionRegions = new Map<string, string | null>();
const flagLoaders = import.meta.glob<string>(
  "../node_modules/flag-icons/flags/4x3/*.svg",
  { query: "?url", import: "default" },
);
const flagUrlCache = new Map<string, string>();

function VisitorRegion({ code }: { code: string | null | undefined }) {
  const lower = code?.toLowerCase();
  const name = code && chatRegionName(code);
  const [flagUrl, setFlagUrl] = useState<string | undefined>(() =>
    lower ? flagUrlCache.get(lower) : undefined,
  );
  useEffect(() => {
    if (!lower || !name) {
      setFlagUrl(undefined);
      return;
    }
    const cached = flagUrlCache.get(lower);
    if (cached) {
      setFlagUrl(cached);
      return;
    }
    const loader =
      flagLoaders[`../node_modules/flag-icons/flags/4x3/${lower}.svg`];
    if (!loader) {
      setFlagUrl(undefined);
      return;
    }
    let active = true;
    void loader()
      .then((url) => {
        flagUrlCache.set(lower, url);
        if (active) setFlagUrl(url);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [lower, name]);
  if (code && name && flagUrl)
    return (
      <img
        className="website-chat-region fi"
        src={flagUrl}
        alt={`推测地区：${name}`}
        title={`推测地区：${name}`}
        width={16}
        height={12}
      />
    );
  if (code && name)
    return (
      <span
        className="website-chat-region website-chat-region-code"
        role="img"
        aria-label={`推测地区：${name}`}
        title={`推测地区：${name}`}
      >
        {code}
      </span>
    );
  return (
    <span
      className="website-chat-region website-chat-region-unknown"
      role="img"
      aria-label="地区未确定"
      title="地区未确定"
    >
      <Globe size={13} aria-hidden="true" />
    </span>
  );
}

const visitorLabel = (thread: ChatConversation["thread"]) =>
  thread.visitorName || `访客 ${thread.id.slice(-6)}`;
const showTime = (value: string) => {
  const date = new Date(
    /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)
      ? value
      : `${value.replace(" ", "T")}Z`,
  );
  return Number.isNaN(+date)
    ? ""
    : date.toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
};

export function WebsiteChatPanel({
  refresh,
  disconnected,
  onUnread,
}: {
  refresh: number;
  disconnected: () => void;
  onUnread: (count: number) => void;
}) {
  const [chats, setChats] = useState<ChatThreads>();
  const [regions, setRegions] = useState(() => new Map(sessionRegions));
  const [selected, setSelected] = useState("");
  const [conversation, setConversation] = useState<ChatConversation>();
  const [query, setQuery] = useState("");
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [loadingThread, setLoadingThread] = useState("");
  const [error, setError] = useState("");
  const [rename, setRename] = useState<string>();
  const [showSnippets, setShowSnippets] = useState(false);
  const [suggesting, setSuggesting] = useState("");
  const selectedRef = useRef("");
  const generation = useRef(0);
  const polling = useRef(false);
  const identifyingRegions = useRef(false);
  const nextRegionAttempt = useRef(0);
  const changing = useRef(false);
  const suggestingThread = useRef("");
  const history = useRef<HTMLDivElement>(null);
  const followHistory = useRef(true);
  const current =
    conversation?.thread.id === selected ? conversation : undefined;
  const lastMessage = current?.messages.at(-1)?.id;
  const draft = drafts[selected] ?? "";
  const isSuggesting = !!suggesting && suggesting === selected;

  useLayoutEffect(() => {
    if (followHistory.current && history.current)
      history.current.scrollTop = history.current.scrollHeight;
  }, [lastMessage, selected]);

  async function updateChat(threadId: string) {
    const request = ++generation.current;
    const [list, detail] = await Promise.all([
      api.websiteInquiries({ type: "chat-threads", visitorSamples: true }),
      threadId
        ? api.websiteInquiries({ type: "chat-messages", threadId })
        : undefined,
    ]);
    if (request !== generation.current) return;
    if (!list.connected || detail?.connected === false) return disconnected();
    const opened =
      detail && "conversation" in detail ? detail.conversation : undefined;
    if (opened) setConversation(opened);
    if ("chats" in list) {
      const threads = list.chats.threads.map((thread) => {
        if (thread.id !== opened?.thread.id) return thread;
        const visitorSample =
          thread.visitorSample ||
          opened.messages
            .filter(({ sender }) => sender === "visitor")
            .slice(-3)
            .reverse()
            .map(({ originalBody, body }) =>
              (originalBody || body).slice(0, 400),
            )
            .join("\n")
            .trim()
            .slice(0, chatRegionSampleLimit);
        return { ...thread, ...opened.thread, visitorSample };
      });
      const unreadCount = threads.reduce(
        (total, thread) => total + thread.adminUnreadCount,
        0,
      );
      setChats({ threads, unreadCount });
      onUnread(unreadCount);
    }
  }

  useEffect(() => {
    if (
      !chats ||
      identifyingRegions.current ||
      Date.now() < nextRegionAttempt.current
    )
      return;
    const samples = [
      ...new Set(chats.threads.map(({ visitorSample }) => visitorSample)),
    ]
      .filter((sample): sample is string => !!sample && !regions.has(sample))
      .slice(0, chatRegionBatchSize);
    if (!samples.length) return;
    identifyingRegions.current = true;
    void api
      .identifyWebsiteChatRegions(samples)
      .then((codes) => {
        identifyingRegions.current = false;
        const results = samples.map(
          (sample, index) => [sample, codes[index] ?? null] as const,
        );
        results.forEach(([sample, code]) => sessionRegions.set(sample, code));
        // Keep only this session's recent classifications, including ambiguous results.
        while (sessionRegions.size > 500)
          sessionRegions.delete(sessionRegions.keys().next().value!);
        setRegions((previous) => new Map([...previous, ...results]));
      })
      .catch(() => {
        identifyingRegions.current = false;
        nextRegionAttempt.current = Date.now() + 60_000;
      });
  }, [chats, regions]);

  const poll = useEffectEvent(async () => {
    if (changing.current || polling.current || loadingThread || document.hidden)
      return;
    polling.current = true;
    const request = generation.current + 1;
    try {
      await updateChat(selectedRef.current);
    } catch (cause) {
      if (request === generation.current) setError(websiteAdminError(cause));
    } finally {
      polling.current = false;
    }
  });
  useEffect(() => {
    void poll();
    const interval = window.setInterval(() => void poll(), 5000);
    return () => {
      window.clearInterval(interval);
      generation.current++;
    };
  }, [refresh]);

  async function openThread(threadId: string) {
    if (changing.current || (selectedRef.current === threadId && current))
      return;
    selectedRef.current = threadId;
    followHistory.current = true;
    setSelected(threadId);
    setRename(undefined);
    setShowSnippets(false);
    setLoadingThread(threadId);
    setError("");
    try {
      await updateChat(threadId);
    } catch (cause) {
      if (selectedRef.current === threadId) setError(websiteAdminError(cause));
    } finally {
      if (selectedRef.current === threadId) setLoadingThread("");
    }
  }

  async function suggestReply() {
    if (!current || changing.current || suggestingThread.current) return;
    const messages = current.messages
      .slice(-chatReplyHistoryLimit)
      .map(({ sender, body, originalBody }) => ({
        sender,
        body: (body || originalBody).trim().slice(0, chatReplyLengthLimit),
      }))
      .filter(({ body }) => body);
    if (!messages.length) return;
    const threadId = selected;
    suggestingThread.current = threadId;
    setSuggesting(threadId);
    setError("");
    try {
      const reply = await api.suggestWebsiteChat({ messages, draft });
      if (selectedRef.current === threadId)
        setDrafts((previous) =>
          (previous[threadId] ?? "") === draft
            ? { ...previous, [threadId]: reply }
            : previous,
        );
    } catch (cause) {
      if (selectedRef.current === threadId) setError(websiteAdminError(cause));
    } finally {
      suggestingThread.current = "";
      setSuggesting("");
    }
  }

  async function changeChat(action: WebsiteAdminAction) {
    if (!current || changing.current) return;
    changing.current = true;
    generation.current++;
    setBusy(true);
    setError("");
    try {
      const result = await api.websiteInquiries(action);
      if (!result.connected) return disconnected();
      if ("conversation" in result) {
        followHistory.current = true;
        setConversation(result.conversation);
      }
      if ("renamedThread" in result) {
        setConversation({ ...current, thread: result.renamedThread });
        setRename(undefined);
      }
      if (action.type === "chat-reply")
        setDrafts((previous) => ({ ...previous, [selected]: "" }));
      if (
        action.type === "chat-clear" ||
        ("conversation" in result && !result.conversation.messages.length)
      ) {
        selectedRef.current = "";
        setSelected("");
      }
      await updateChat(selectedRef.current);
    } catch (cause) {
      setError(websiteAdminError(cause));
    } finally {
      changing.current = false;
      setBusy(false);
    }
  }

  const needle = query.trim().toLowerCase();
  const threads = chats?.threads.filter(
    (thread) =>
      (!onlyUnread || thread.adminUnreadCount > 0 || thread.id === selected) &&
      (!needle ||
        `${visitorLabel(thread)} ${thread.lastMessage}`
          .toLowerCase()
          .includes(needle)),
  );

  return (
    <>
      {error && (
        <p className="website-inquiries-error" role="alert">
          {error}
        </p>
      )}
      <div className="website-admin-grid">
        <aside className="website-admin-rail" aria-label="在线对话列表">
          <div className="website-admin-filters">
            <input
              type="search"
              aria-label="搜索对话"
              placeholder="搜索访客或最近消息"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <button
              type="button"
              className="button"
              aria-pressed={onlyUnread}
              onClick={() => setOnlyUnread(!onlyUnread)}
            >
              未读{chats?.unreadCount ? ` ${chats.unreadCount}` : ""}
            </button>
          </div>
          <div className="website-admin-list">
            {threads?.map((thread) => (
              <button
                className="website-admin-item"
                key={thread.id}
                type="button"
                disabled={busy}
                aria-current={selected === thread.id}
                onClick={() => void openThread(thread.id)}
              >
                <span className="website-admin-row">
                  <span className="website-chat-visitor">
                    <VisitorRegion
                      code={
                        thread.visitorSample
                          ? regions.get(thread.visitorSample)
                          : undefined
                      }
                    />
                    <strong>{visitorLabel(thread)}</strong>
                  </span>
                  <small>{showTime(thread.lastMessageAt)}</small>
                </span>
                <span className="website-admin-row">
                  <span>{thread.lastMessage}</span>
                  {thread.adminUnreadCount > 0 && (
                    <span className="website-admin-badge">
                      {thread.adminUnreadCount}
                    </span>
                  )}
                </span>
              </button>
            ))}
            {!threads?.length && (
              <p className="website-admin-empty">
                {chats ? "暂无匹配的对话" : "正在读取在线对话…"}
              </p>
            )}
          </div>
        </aside>
        {!current ? (
          <div className="website-admin-empty">
            <MessageCircle size={23} />
            {loadingThread ? "正在读取消息…" : "选择一个访客对话"}
          </div>
        ) : (
          <section className="website-admin-detail" aria-label="当前对话">
            <header className="website-admin-toolbar">
              {rename === undefined ? (
                <div className="website-admin-row">
                  <strong>{visitorLabel(current.thread)}</strong>
                  <button
                    className="icon-button"
                    type="button"
                    title="修改访客名称"
                    aria-label="修改访客名称"
                    disabled={busy}
                    onClick={() => setRename(current.thread.visitorName)}
                  >
                    <Pencil size={14} />
                  </button>
                </div>
              ) : (
                <form
                  className="website-admin-row"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void changeChat({
                      type: "chat-rename",
                      threadId: selected,
                      name: rename,
                    });
                  }}
                >
                  <input
                    aria-label="访客名称"
                    value={rename}
                    maxLength={80}
                    onChange={(event) => setRename(event.target.value)}
                  />
                  <button className="button" disabled={busy}>
                    保存
                  </button>
                  <button
                    className="button"
                    type="button"
                    disabled={busy}
                    onClick={() => setRename(undefined)}
                  >
                    取消
                  </button>
                </form>
              )}
              <div className="website-chat-toolbar-actions">
                <button
                  className="button"
                  type="button"
                  title="备注与快捷回复"
                  aria-label="备注与快捷回复"
                  disabled={busy || isSuggesting}
                  onClick={() => setShowSnippets(true)}
                >
                  <Ellipsis size={16} />
                </button>
                <button
                  className="button"
                  type="button"
                  disabled={busy || !current.messages.length}
                  onClick={() => {
                    if (
                      window.confirm(
                        "清空此对话会同时删除网站端的消息记录，确定清空？",
                      )
                    )
                      void changeChat({
                        type: "chat-clear",
                        threadId: selected,
                      });
                  }}
                >
                  清空对话
                </button>
              </div>
            </header>
            <div
              className="website-chat-history"
              role="log"
              aria-label="会话消息"
              ref={history}
              onScroll={(event) => {
                const pane = event.currentTarget;
                followHistory.current =
                  pane.scrollHeight - pane.clientHeight - pane.scrollTop < 48;
              }}
            >
              {current.messages.map((message) => {
                const outgoing = message.sender === "admin";
                const body = outgoing
                  ? message.body ||
                    message.translatedBody ||
                    message.originalBody
                  : message.originalBody || message.body;
                const secondary = (
                  outgoing ? message.originalBody : message.translatedBody
                ).trim();
                return (
                  <article
                    className="website-chat-message"
                    data-sender={message.sender}
                    key={message.id}
                    aria-label={
                      outgoing
                        ? "客服消息"
                        : `${visitorLabel(current.thread)}的消息`
                    }
                  >
                    <p className="website-chat-bubble">{body}</p>
                    {secondary && secondary !== body.trim() && (
                      <p className="website-chat-translation">
                        <span>{outgoing ? "原文：" : "译文："}</span>
                        {secondary}
                      </p>
                    )}
                    <footer className="website-chat-message-footer">
                      <small>{showTime(message.createdAt)}</small>
                      <button
                        className="icon-button"
                        type="button"
                        title="删除消息"
                        aria-label="删除消息"
                        disabled={busy}
                        onClick={() => {
                          if (window.confirm("确定删除这条网站对话消息？"))
                            void changeChat({
                              type: "chat-delete",
                              threadId: selected,
                              messageId: message.id,
                            });
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </footer>
                  </article>
                );
              })}
              {!current.messages.length && (
                <p className="website-admin-empty">暂无消息</p>
              )}
            </div>
            <form
              className="website-chat-composer"
              onSubmit={(event) => {
                event.preventDefault();
                if (draft.trim() && suggestingThread.current !== selected)
                  void changeChat({
                    type: "chat-reply",
                    threadId: selected,
                    body: draft,
                  });
              }}
            >
              <textarea
                aria-label="在线回复"
                placeholder="输入在线回复…"
                value={draft}
                disabled={busy}
                readOnly={isSuggesting}
                maxLength={chatReplyLengthLimit}
                onChange={(event) =>
                  setDrafts((previous) => ({
                    ...previous,
                    [selected]: event.target.value,
                  }))
                }
              />
              <div className="website-chat-composer-actions">
                <button
                  type="button"
                  className="button"
                  disabled={busy || !!suggesting || !current.messages.length}
                  onClick={() => void suggestReply()}
                >
                  {isSuggesting ? (
                    <Loader2 size={15} className="spin" />
                  ) : (
                    <Sparkles size={15} />
                  )}
                  {isSuggesting ? "生成中…" : "AI 建议"}
                </button>
                <button
                  type="submit"
                  className="button primary"
                  disabled={busy || isSuggesting || !draft.trim()}
                >
                  <Send size={15} /> 发送
                </button>
              </div>
            </form>
            {showSnippets && (
              <Dialog
                title="备注与快捷回复"
                close={() => setShowSnippets(false)}
              >
                <WebsiteChatSnippets
                  key={selected}
                  threadId={selected}
                  locale={current.thread.locale}
                  onInsert={(value) => {
                    setDrafts((previous) => ({
                      ...previous,
                      [selected]: value,
                    }));
                    setShowSnippets(false);
                  }}
                />
              </Dialog>
            )}
          </section>
        )}
      </div>
    </>
  );
}
