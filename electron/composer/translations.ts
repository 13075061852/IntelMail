import {
  currentTranslation,
  draftTranslationPrompt,
  parseDraftTranslation,
} from "../../shared/mail/draft-translation.js";
import {
  htmlSegmentsChunkPrompt,
  htmlSegmentsTranslationPrompt,
  parseHtmlSegmentsTranslation,
  parseReplyTranslation,
  replyTranslationPrompt,
  type ReplyTranslation,
} from "../../shared/mail/reply-translation.js";
import {
  cleanHtmlMailText,
  prepareHtmlTranslation,
  splitHtmlTranslationChunks,
  splitPlainTextChunks,
} from "../mail/html.js";
import { latest } from "../../shared/domain.js";
import {
  contentLanguageName,
  type ContentLanguage,
} from "../../shared/content-languages.js";
import type { ComposerRuntime } from "./runtime.js";

export class MailTranslator {
  constructor(private readonly context: ComposerRuntime) {}
  async translateDraft(customerId: string, version: number) {
    const state = this.context.readState();
    const customer = state.customers.find((c) => c.id === customerId);
    const draft = customer ? latest(customer) : undefined;
    if (!draft || draft.version !== version)
      throw new Error("邮件版本已变化，请查看最新邮件后重试");
    const cached = currentTranslation(draft);
    if (cached) return cached;
    if (state.demo)
      throw new Error("示例空间不调用在线模型，请在真实工作区翻译邮件");
    return this.context.trackTask(() =>
      this.context.auth.withRuntime(state.settings, async (runtime) => {
        const model = runtime.getModel(
          state.settings.provider,
          state.settings.model,
        );
        if (!model) throw new Error("未找到翻译模型，请检查模型配置");
        const translated = parseDraftTranslation(
          await this.context.structuredText(
            runtime,
            model,
            draftTranslationPrompt,
            {
              subject: draft.subject,
              body: draft.body,
              targetLanguage: "简体中文",
            },
            "翻译",
            90_000,
            true,
          ),
        );
        const translation = {
          language: "zh-CN" as const,
          ...translated,
          sourceSubject: draft.subject,
          sourceBody: draft.body,
        };
        this.context.store.mutate((s) => {
          const customer = s.customers.find((c) => c.id === customerId);
          const current = customer ? latest(customer) : undefined;
          if (
            !current ||
            current.version !== version ||
            current.subject !== draft.subject ||
            current.body !== draft.body
          )
            throw new Error("邮件已修改，本次译文未保存，请重新翻译最新版本");
          current.translation = translation;
        });
        return translation;
      }),
    );
  }
  private async mapWithConcurrency<T, R>(
    items: T[],
    limit: number,
    worker: (item: T, index: number) => Promise<R>,
  ): Promise<R[]> {
    const results = new Array<R>(items.length);
    let cursor = 0;
    const run = async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await worker(items[index], index);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(limit, items.length) }, () => run()),
    );
    return results;
  }
  async translateReply(
    subject: string,
    body: string,
    targetLanguage: ContentLanguage = "zh",
    htmlBody?: string,
  ): Promise<ReplyTranslation> {
    const state = this.context.readState();
    if (state.demo)
      throw new Error("示例空间不调用在线模型，请在真实工作区翻译回复");
    return this.context.trackTask(() =>
      this.context.auth.withRuntime(state.settings, async (runtime) => {
        const model = runtime.getModel(
          state.settings.provider,
          state.settings.model,
        );
        if (!model) throw new Error("未找到翻译模型，请检查模型配置");
        const targetName = contentLanguageName(targetLanguage);
        if (htmlBody && htmlBody.trim()) {
          const plan = prepareHtmlTranslation(htmlBody);
          if (plan.segments.length === 0) {
            if (!subject.trim()) {
              return {
                subject,
                body: cleanHtmlMailText(htmlBody) || body,
                htmlBody,
              };
            }
            const parsed = parseHtmlSegmentsTranslation(
              await this.context.structuredText(
                runtime,
                model,
                htmlSegmentsTranslationPrompt,
                { subject, segments: {}, targetLanguage: targetName },
                "翻译",
                90_000,
                true,
              ),
              [],
              true,
            );
            return {
              subject: parsed.subject ?? subject,
              body: cleanHtmlMailText(htmlBody) || body,
              htmlBody,
            };
          }
          const chunks = splitHtmlTranslationChunks(plan.segments);
          const translatedChunks = await this.mapWithConcurrency(
            chunks,
            4,
            async (chunk, index) => {
              const keys = chunk.map((segment) => segment.id);
              const segmentsMap = Object.fromEntries(
                chunk.map((segment) => [segment.id, segment.text]),
              );
              const includeSubject = index === 0;
              const raw = await this.context.structuredText(
                runtime,
                model,
                includeSubject
                  ? htmlSegmentsTranslationPrompt
                  : htmlSegmentsChunkPrompt,
                includeSubject
                  ? {
                      subject,
                      segments: segmentsMap,
                      targetLanguage: targetName,
                    }
                  : { segments: segmentsMap, targetLanguage: targetName },
                "翻译",
                90_000,
                true,
              );
              return parseHtmlSegmentsTranslation(raw, keys, includeSubject);
            },
          );
          const merged: Record<string, string> = {};
          for (const chunk of translatedChunks) {
            Object.assign(merged, chunk.segments);
          }
          const translatedHtml = plan.apply(merged);
          return {
            subject: translatedChunks[0]?.subject ?? subject,
            body: cleanHtmlMailText(translatedHtml) || body,
            htmlBody: translatedHtml,
          };
        }
        const chunks = splitPlainTextChunks(body);
        if (chunks.length === 1) {
          return parseReplyTranslation(
            await this.context.structuredText(
              runtime,
              model,
              replyTranslationPrompt,
              {
                subject,
                body,
                targetLanguage: targetName,
              },
              "翻译",
              90_000,
              true,
            ),
          );
        }
        const translatedChunks = await this.mapWithConcurrency(
          chunks,
          4,
          async (chunk, index) =>
            parseReplyTranslation(
              await this.context.structuredText(
                runtime,
                model,
                replyTranslationPrompt,
                {
                  subject: index === 0 ? subject : "",
                  body: chunk,
                  targetLanguage: targetName,
                },
                "翻译",
                90_000,
                true,
              ),
            ),
        );
        return {
          subject: translatedChunks[0]?.subject ?? subject,
          body: translatedChunks.map((chunk) => chunk.body).join("\n\n"),
        };
      }),
    );
  }
}
