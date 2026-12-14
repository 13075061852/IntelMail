import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, CircleAlert, Loader2, Send, Sparkles } from "lucide-react";
import {
  websiteNewsBriefLimit,
  type WebsiteNewsWritten,
} from "../../../shared/website/news";
import type { NewsShot } from "../../../shared/website/news-layout";

export type NewsEntry =
  | { type: "step" | "error"; text: string }
  | { type: "draft"; draft: WebsiteNewsWritten }
  | {
      type: "image";
      src: string;
      label: string;
      generated?: boolean;
      role?: NewsShot["role"];
      assetId?: string;
    };
export type NewsTurn = {
  id: string;
  instruction: string;
  entries: NewsEntry[];
};

export function WebsiteNewsConversation({
  turns,
  pending,
  hasDraft,
  canWrite,
  initialInstruction,
  onInitialInstructionChange,
  canIllustrate,
  modelControls,
  ask,
  retryImage,
  imageRoles,
  chosenImage,
  toggleImage,
  actions,
}: {
  turns: NewsTurn[];
  pending: boolean;
  hasDraft: boolean;
  canWrite: boolean;
  initialInstruction: string;
  onInitialInstructionChange: (value: string) => void;
  canIllustrate: boolean;
  modelControls: ReactNode;
  ask: (instruction: string) => void;
  retryImage: (role: NewsShot["role"]) => void;
  imageRoles: NewsShot["role"][];
  chosenImage: (role: NewsShot["role"], assetId: string) => boolean | undefined;
  toggleImage: (role: NewsShot["role"]) => void;
  actions?: ReactNode;
}) {
  const [revisionInput, setRevisionInput] = useState("");
  const input = hasDraft ? revisionInput : initialInstruction;
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const activeTurn = turns.at(-1);
  const activeId = activeTurn?.id;
  const latest = activeTurn?.entries.at(-1);
  const enabled = !pending && canWrite;
  const sendLabel = hasDraft ? "发送" : "开始生成";
  useEffect(() => {
    follow.current = true;
  }, [activeId]);
  useEffect(() => {
    if (follow.current && log.current)
      log.current.scrollTop = log.current.scrollHeight;
  }, [turns, pending]);

  function send() {
    const message = input.trim();
    if (!enabled || (hasDraft && !message)) return;
    follow.current = true;
    ask(message);
    setRevisionInput("");
  }

  return (
    <section className="website-news-chat" aria-label="AI 写作对话">
      <h3>
        <Sparkles size={15} aria-hidden="true" /> AI 写作对话
      </h3>
      <div
        className="website-news-chat-log"
        ref={log}
        tabIndex={0}
        aria-label="写作过程和生成结果"
        onScroll={(event) => {
          const area = event.currentTarget;
          follow.current =
            area.scrollHeight - area.scrollTop - area.clientHeight < 45;
        }}
      >
        {!turns.length && (
          <div className="website-news-workbench-empty">
            <Sparkles size={23} aria-hidden="true" />
            <span>开始生成后会在这里显示写作进度</span>
          </div>
        )}
        {turns.map((turn) => (
          <div className="website-news-chat-turn" key={turn.id}>
            <p className="website-news-chat-user">{turn.instruction}</p>
            <div className="website-news-chat-responses">
              {turn.entries.map((entry, index) => {
                if (entry.type === "draft")
                  return (
                    <article className="website-news-chat-draft" key={index}>
                      <strong>{entry.draft.titleEn}</strong>
                      <p>{entry.draft.excerptEn}</p>
                      <details>
                        <summary>查看英文正文</summary>
                        <div>{entry.draft.markdownEn}</div>
                      </details>
                    </article>
                  );
                if (entry.type === "image") {
                  const { role, assetId } = entry;
                  const chosen =
                    role && assetId && canIllustrate
                      ? chosenImage(role, assetId)
                      : undefined;
                  return (
                    <figure className="website-news-chat-image" key={index}>
                      <img
                        src={entry.src}
                        alt={entry.label}
                        referrerPolicy={
                          entry.generated ? undefined : "no-referrer"
                        }
                        onLoad={() => {
                          if (follow.current && log.current)
                            log.current.scrollTop = log.current.scrollHeight;
                        }}
                      />
                      <figcaption>
                        {entry.label}
                        {canIllustrate && role && imageRoles.includes(role) && (
                          <span className="website-news-image-actions">
                            {chosen !== undefined && (
                              <label>
                                <input
                                  type="checkbox"
                                  checked={chosen}
                                  disabled={pending}
                                  onChange={() => toggleImage(role)}
                                />{" "}
                                采用这张
                              </label>
                            )}
                            <button
                              type="button"
                              className="text-button"
                              disabled={pending}
                              onClick={() => retryImage(role)}
                            >
                              重生成这张
                            </button>
                          </span>
                        )}
                      </figcaption>
                    </figure>
                  );
                }
                if (entry.type === "error")
                  return (
                    <p
                      className="website-news-feedback"
                      role="alert"
                      key={index}
                    >
                      {entry.text}
                    </p>
                  );
                const running = pending && entry === latest;
                const failed = turn.entries[index + 1]?.type === "error";
                const StatusIcon = running
                  ? Loader2
                  : failed
                    ? CircleAlert
                    : Check;
                return (
                  <p
                    className="website-news-chat-step"
                    data-running={running}
                    data-failed={failed}
                    key={index}
                  >
                    <StatusIcon
                      size={14}
                      className={running ? "spin" : undefined}
                      aria-hidden="true"
                    />
                    {running ? entry.text : entry.text.replace("正在", "")}
                  </p>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="website-news-chat-live" role="status">
        {pending && latest?.type === "step" ? latest.text : ""}
      </div>
      <div className="website-news-chat-input">
        {!pending && actions && (
          <div className="website-news-chat-apply">{actions}</div>
        )}
        <div className="website-news-chat-composer">
          <label>
            <textarea
              aria-label={hasDraft ? "发送修改要求" : "首稿写作要求"}
              rows={2}
              value={input}
              maxLength={websiteNewsBriefLimit}
              disabled={!enabled}
              placeholder={
                hasDraft
                  ? "例如：缩短开头，增加两个露营场景。"
                  : canWrite
                    ? "输入写作要求，留空按默认生成"
                    : "先在左侧选择产品。"
              }
              onChange={(event) =>
                (hasDraft ? setRevisionInput : onInitialInstructionChange)(
                  event.target.value,
                )
              }
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                  send();
                }
              }}
            />
          </label>
          <div className="website-news-chat-toolbar">
            <div className="website-news-chat-controls">{modelControls}</div>
            <button
              type="button"
              className="button primary website-news-chat-send"
              aria-label={sendLabel}
              title={sendLabel}
              disabled={!enabled || (hasDraft && !input.trim())}
              onClick={send}
            >
              {pending && !hasDraft ? (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              ) : (
                <Send size={14} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
