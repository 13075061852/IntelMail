import { Loader2, Send, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  connectedModels,
  connectedProviders,
  type AuthSnapshot,
} from "../../../shared/auth";
import {
  replyHistoryLimit,
  replyInstructionLimit,
  type WebsiteReplyRequest,
  type WebsiteReplySuggestion,
  type WebsiteReplyTurn,
} from "../../../shared/website/reply-assistant";
import { api } from "../../bridge";
import {
  contentLanguage,
  contentLanguageOptions,
  type ContentLanguage,
} from "../../../shared/content-languages";
import { Select } from "../../components/Select";
import { MailHtml } from "../../components/MailHtml";
import { outreachHtml } from "../../../shared/mail/outreach-html";
import type { Company } from "../../../shared/domain";
import "./website-reply-assistant.css";

export function WebsiteReplyAssistant({
  customer,
  sender,
  company,
  attachPersonalCard,
  personalImage,
  defaultModel,
  draft,
  disabled,
  onApply,
}: {
  customer: WebsiteReplyRequest["customer"];
  sender: string;
  company?: Company;
  attachPersonalCard: boolean;
  personalImage?: string;
  defaultModel?: WebsiteReplyRequest["modelSelection"];
  draft: WebsiteReplyRequest["draft"];
  disabled: boolean;
  onApply: (suggestion: WebsiteReplySuggestion) => void;
}) {
  const [turns, setTurns] = useState<WebsiteReplyTurn[]>([]);
  const [input, setInput] = useState("");
  const [targetLanguage, setTargetLanguage] = useState<ContentLanguage>();
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [applied, setApplied] = useState<number>();
  const [translatedTurns, setTranslatedTurns] = useState(
    () => new Set<number>(),
  );
  const [auth, setAuth] = useState<AuthSnapshot>();
  const [modelError, setModelError] = useState(false);
  const [modelLoad, setModelLoad] = useState(0);
  const [chosenKey, setChosenKey] = useState("");
  const inFlight = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const pane = scroll.current;
    if (pane) pane.scrollTop = pane.scrollHeight;
  }, [turns, pending, error]);
  useEffect(() => {
    let alive = true;
    void api
      .getAuth()
      .then((snapshot) => {
        if (alive) setAuth(snapshot);
      })
      .catch(() => {
        if (alive) setModelError(true);
      });
    return () => {
      alive = false;
    };
  }, [modelLoad]);
  const defaultProvider = defaultModel?.provider;
  const defaultModelId = defaultModel?.model;
  const models = useMemo(
    () =>
      connectedProviders(auth).flatMap((provider) =>
        connectedModels(auth, provider.id)
          .filter(
            (entry) =>
              provider.id !== "custom" ||
              (defaultProvider === "custom" && defaultModelId === entry.id),
          )
          .map((entry) => ({
            value: JSON.stringify([provider.id, entry.id]),
            label: `${provider.name} · ${entry.id}`,
            provider: provider.id,
            model: entry.id,
          })),
      ),
    [auth, defaultProvider, defaultModelId],
  );
  const chosen =
    models.find((item) => item.value === chosenKey) ??
    models.find(
      (item) =>
        item.provider === defaultProvider && item.model === defaultModelId,
    ) ??
    models[0];
  const modelPlaceholder = modelError
    ? "模型加载失败"
    : auth
      ? "暂无已登录模型"
      : "正在读取模型…";
  const canAsk = !disabled && !!sender && !!chosen && !pending;
  const previewCompany = company && {
    ...company,
    attachPersonalCard,
    personalCardImage: personalImage || company.personalCardImage,
  };

  async function ask(instruction: string) {
    const text = instruction.trim();
    if (!text || !canAsk || !chosen || inFlight.current) return;
    inFlight.current = true;
    setPending(text);
    setError("");
    try {
      const suggestion = await api.suggestWebsiteReply({
        sender,
        modelSelection: { provider: chosen.provider, model: chosen.model },
        targetLanguage,
        customer,
        draft,
        history: turns
          .slice(-replyHistoryLimit)
          .map(({ instruction, suggestion: { subject, body } }) => ({
            instruction,
            suggestion: { subject, body },
          })),
        instruction: text,
      });
      setTurns((previous) => [...previous, { instruction: text, suggestion }]);
      setInput("");
    } catch (cause) {
      setError(
        (cause instanceof Error ? cause.message : String(cause)).replace(
          /^Error invoking remote method '[^']+': (?:Error: )?/,
          "",
        ),
      );
      setInput(text);
    } finally {
      setPending("");
      inFlight.current = false;
    }
  }

  return (
    <section className="website-reply-ai" aria-label="AI 回复建议">
      <div className="website-reply-ai-heading">
        <Sparkles size={17} aria-hidden="true" />
        <div>
          <h3>AI 回复建议</h3>
        </div>
      </div>
      <div
        className="website-reply-ai-history"
        ref={scroll}
        tabIndex={0}
        aria-label="AI 对话记录"
      >
        {!turns.length && !pending && !error && (
          <div className="website-reply-ai-empty">
            <button
              type="button"
              className="button"
              disabled={!canAsk || !!input.trim()}
              onClick={() => void ask("根据客户留言起草一封专业、自然的回复。")}
            >
              <Sparkles size={14} aria-hidden="true" /> 生成回复建议
            </button>
          </div>
        )}
        {turns.map(({ instruction, suggestion }, index) => {
          const translated = translatedTurns.has(index);
          const subject = translated
            ? suggestion.zhSubject
            : suggestion.subject;
          const body = translated ? suggestion.zhBody : suggestion.body;
          return (
            <div className="website-reply-ai-turn" key={index}>
              <p className="website-reply-ai-instruction">{instruction}</p>
              <div className="website-reply-ai-suggestion">
                <div className="website-reply-ai-mail-head">
                  <div className="website-reply-ai-mail-toolbar">
                    <span>{translated ? "中文主题" : "主题"}</span>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() =>
                        setTranslatedTurns((previous) => {
                          const next = new Set(previous);
                          if (next.has(index)) next.delete(index);
                          else next.add(index);
                          return next;
                        })
                      }
                    >
                      {translated ? "查看原文" : "查看译文"}
                    </button>
                  </div>
                  <strong lang={translated ? "zh-CN" : undefined}>
                    {subject}
                  </strong>
                </div>
                <div
                  key={translated ? "translation" : "original"}
                  className="website-reply-ai-preview"
                  aria-label={
                    translated ? "AI 邮件中文预览" : "AI 邮件原文预览"
                  }
                  lang={translated ? "zh-CN" : undefined}
                >
                  {previewCompany ? (
                    <MailHtml
                      outgoing
                      html={outreachHtml(
                        body,
                        previewCompany,
                        undefined,
                        previewCompany.personalCardImage,
                      )}
                    />
                  ) : (
                    <p>{body}</p>
                  )}
                </div>
                <div className="website-reply-ai-actions">
                  <button
                    type="button"
                    className="button"
                    disabled={disabled}
                    onClick={() => {
                      onApply(suggestion);
                      setApplied(index);
                    }}
                  >
                    填入邮件
                  </button>
                  {applied === index && (
                    <span role="status">已填入主题和正文</span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {pending && (
          <>
            <p className="website-reply-ai-instruction">{pending}</p>
            <p className="website-reply-ai-feedback" role="status">
              <Loader2 size={15} className="spin" /> 正在生成回复和中文译文…
            </p>
          </>
        )}
        {error && (
          <p className="mail-compose-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <form
        className="website-reply-ai-form"
        onSubmit={(event) => {
          event.preventDefault();
          void ask(input);
        }}
      >
        <div className="website-reply-ai-input">
          <textarea
            aria-label="给 AI 的回复要求"
            rows={2}
            maxLength={replyInstructionLimit}
            placeholder="例如：语气更简洁，先询问采购数量"
            value={input}
            disabled={disabled || !!pending}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key !== "Enter" ||
                !(event.ctrlKey || event.metaKey) ||
                event.nativeEvent.isComposing
              )
                return;
              event.preventDefault();
              void ask(input);
            }}
          />
          <div className="website-reply-ai-input-actions">
            <Select
              className="website-reply-ai-model"
              ariaLabel="回复模型"
              options={
                models.length
                  ? models
                  : [{ value: "", label: modelPlaceholder }]
              }
              value={chosen?.value ?? ""}
              menuMinWidth={250}
              disabled={disabled || !!pending || !models.length}
              onChange={setChosenKey}
            />
            <Select
              ariaLabel="回复语言"
              className="website-reply-ai-language"
              options={[
                { value: "", label: "自动识别语言" },
                ...contentLanguageOptions,
              ]}
              value={targetLanguage ?? ""}
              disabled={disabled || !!pending}
              onChange={(value) =>
                setTargetLanguage(
                  value ? contentLanguage.parse(value) : undefined,
                )
              }
            />
            <button
              type="submit"
              className="button primary website-reply-ai-submit"
              aria-label="提交要求"
              title="提交要求（Ctrl + Enter）"
              disabled={!canAsk || !input.trim()}
            >
              <Send size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
        {modelError ? (
          <button
            type="button"
            className="text-button website-reply-ai-model-hint"
            onClick={() => {
              setModelError(false);
              setModelLoad((value) => value + 1);
            }}
          >
            重新加载模型
          </button>
        ) : (
          auth &&
          !chosen && (
            <p className="website-reply-ai-model-hint">
              请在「设置 → 登录配置」连接模型服务商。
            </p>
          )
        )}
      </form>
    </section>
  );
}
