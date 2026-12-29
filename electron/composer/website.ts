import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Api, Model, TextContent } from "@earendil-works/pi-ai";
import { companyForSender } from "../../shared/domain.js";
import {
  parseWebsiteChatSuggestion,
  parseWebsiteReplySuggestion,
  websiteChatSuggestionPrompt,
  websiteReplyPrompt,
  type WebsiteChatSuggestionRequest,
  type WebsiteReplyRequest,
} from "../../shared/website/reply-assistant.js";
import {
  chatRegionPrompt,
  parseChatRegions,
} from "../../shared/website/chat-regions.js";
import {
  parseWebsiteNewsSuggestion,
  parseWebsiteNewsTranslation,
  prepareWebsiteNewsTranslation,
  websiteNewsPrompt,
  websiteNewsReferencePrompt,
  websiteNewsTargetLanguages,
  websiteNewsTranslationPrompt,
  type WebsiteNewsArticle,
  type WebsiteNewsProgressStep,
  type WebsiteNewsTargetLanguage,
  type WebsiteNewsTranslate,
  type WebsiteNewsTranslateBatch,
  type WebsiteNewsTranslationBatch,
  type WebsiteNewsWrite,
  type WebsiteNewsWritten,
} from "../../shared/website/news.js";
import {
  contentLanguage,
  contentLanguageName,
  contentLanguageOptions,
  type ContentLanguage,
} from "../../shared/content-languages.js";
import {
  parseWebsiteCategoryNames,
  parseWebsiteProductTranslationBatch,
  productTranslationTargets,
  websiteCategoryTranslationPrompt,
  websiteProductTranslationPrompt,
  type WebsiteCategoryTranslate,
  type WebsiteProductTranslate,
} from "../../shared/website/product-languages.js";
import type { CatalogProduct } from "../website/product-catalog.js";
import type { ComposerRuntime } from "./runtime.js";

const websiteTranslationLanguages = Object.fromEntries(
  productTranslationTargets.map((code) => [code, contentLanguageName(code)]),
);

export class WebsiteComposer {
  constructor(private readonly context: ComposerRuntime) {}
  async suggestWebsiteReply(request: WebsiteReplyRequest) {
    const state = this.context.readState();
    if (state.demo) throw new Error("请先进入真实工作区并配置模型");
    const { provider, model: modelId } = request.modelSelection;
    if (
      provider === "custom" &&
      (state.settings.provider !== "custom" ||
        state.settings.model !== modelId ||
        !state.settings.baseUrl)
    )
      throw new Error("请先在设置中保存自定义模型和接口地址");
    const settings = {
      ...state.settings,
      provider,
      model: modelId,
      baseUrl: provider === "custom" ? state.settings.baseUrl : "",
    };
    const company = companyForSender(state, request.sender);
    return this.context.trackTask(() =>
      this.context.auth.withRuntime(settings, async (runtime) => {
        const model = runtime.getModel(provider, modelId);
        if (!model) throw new Error("未找到所选模型，请检查模型配置");
        const text = await this.context.structuredText(
          runtime,
          model,
          websiteReplyPrompt,
          {
            customer: {
              ...request.customer,
              locale: contentLanguage.safeParse(request.customer.locale).data,
            },
            targetLanguage:
              request.targetLanguage &&
              contentLanguageName(request.targetLanguage),
            company: {
              name: company.name,
              products: company.products.slice(0, 6000),
              advantages: company.advantages.slice(0, 3000),
            },
            draft: request.draft,
            history: request.history.map(({ instruction, suggestion }) => ({
              instruction,
              suggestion: {
                ...suggestion,
                body: suggestion.body.slice(0, 5000),
              },
            })),
            instruction: request.instruction,
          },
          "生成回复建议",
        );
        return parseWebsiteReplySuggestion(text);
      }),
    );
  }
  async identifyWebsiteChatRegions(samples: string[]) {
    const { settings, demo } = this.context.readState();
    if (demo) throw new Error("访客地区识别暂不可用");
    return this.context.trackTask(() =>
      this.context.auth.withRuntime(settings, async (runtime) => {
        const model = runtime.getModel(settings.provider, settings.model);
        if (!model) throw new Error("未找到访客地区识别模型");
        const response = await runtime.completeSimple(
          model,
          {
            systemPrompt: chatRegionPrompt,
            messages: [
              {
                role: "user",
                content: JSON.stringify({ samples }),
                timestamp: Date.now(),
              },
            ],
          },
          {
            toolChoice: "none",
            reasoning: "minimal",
            maxRetries: 0,
            timeoutMs: 8000,
          },
        );
        if (response.stopReason !== "stop")
          throw new Error("访客地区识别未完成");
        const output = response.content
          .filter((part): part is TextContent => part.type === "text")
          .map(({ text }) => text)
          .join("");
        return parseChatRegions(output, samples.length);
      }),
    );
  }
  async suggestWebsiteChat({ messages, draft }: WebsiteChatSuggestionRequest) {
    const { settings, company, demo } = this.context.readState();
    if (demo) throw new Error("请先进入真实工作区并配置模型");
    return this.context.trackTask(() =>
      this.context.auth.withRuntime(settings, async (runtime) => {
        const model = runtime.getModel(settings.provider, settings.model);
        if (!model) throw new Error("未找到所选模型，请检查模型配置");
        return parseWebsiteChatSuggestion(
          await this.context.structuredText(
            runtime,
            model,
            websiteChatSuggestionPrompt,
            {
              messages,
              draft,
              company: {
                name: company.name,
                products: company.products.slice(0, 6000),
                advantages: company.advantages.slice(0, 3000),
              },
            },
            "生成在线回复建议",
          ),
        );
      }),
    );
  }
  async translateWebsiteNews({
    source,
    targetLanguage,
    modelSelection,
  }: WebsiteNewsTranslate) {
    const translation = prepareWebsiteNewsTranslation(source);
    return this.withWebsiteTranslationModel(
      modelSelection,
      (runtime, model) =>
        this.translateNewsLanguage(runtime, model, translation, targetLanguage),
      "news-translation",
    );
  }
  async translateWebsiteNewsBatch(
    {
      source,
      modelSelection,
      languages = websiteNewsTargetLanguages,
    }: Omit<WebsiteNewsTranslateBatch, "requestId">,
    ready?: (
      language: WebsiteNewsTargetLanguage,
      text: import("../../shared/website/news.js").WebsiteNewsTranslation,
    ) => void,
  ): Promise<WebsiteNewsTranslationBatch> {
    const translation = prepareWebsiteNewsTranslation(source);
    return this.withWebsiteTranslationModel(
      modelSelection,
      async (runtime, model) => {
        const batch: WebsiteNewsTranslationBatch = {
          translations: {},
          errors: {},
        };
        // Keep the model lease until every language settles. The renderer also
        // receives each validated translation while slower languages are pending.
        await Promise.all(
          languages.map(async (language) => {
            try {
              const text = await this.translateNewsLanguage(
                runtime,
                model,
                translation,
                language,
              );
              batch.translations[language] = text;
              try {
                ready?.(language, text);
              } catch {
                /* A closed window does not invalidate the translation. */
              }
            } catch (cause) {
              const label =
                contentLanguageOptions.find((item) => item.value === language)
                  ?.label ?? language;
              batch.errors[language] =
                label +
                " · " +
                (cause instanceof Error ? cause.message : String(cause));
            }
          }),
        );
        return batch;
      },
      "news-translation",
    );
  }
  private async translateNewsLanguage(
    runtime: ModelRuntime,
    model: Model<Api>,
    translation: ReturnType<typeof prepareWebsiteNewsTranslation>,
    language: ContentLanguage,
  ) {
    const text = await this.context.structuredText(
      runtime,
      model,
      websiteNewsTranslationPrompt,
      {
        source: translation.source,
        targetLanguage: contentLanguageName(language),
      },
      "翻译新闻",
    );
    return translation.validate(parseWebsiteNewsTranslation(text));
  }
  async translateWebsiteProduct({
    source,
    modelSelection,
  }: WebsiteProductTranslate) {
    const text = await this.translateWebsiteText(
      { source, targetLanguages: websiteTranslationLanguages },
      modelSelection,
      websiteProductTranslationPrompt,
      "翻译商品",
      240_000,
    );
    return parseWebsiteProductTranslationBatch(source, text);
  }
  async translateWebsiteCategory({
    name,
    modelSelection,
  }: WebsiteCategoryTranslate) {
    const text = await this.translateWebsiteText(
      { name, targetLanguages: websiteTranslationLanguages },
      modelSelection,
      websiteCategoryTranslationPrompt,
      "翻译分类名称",
    );
    return parseWebsiteCategoryNames(text);
  }
  private async translateWebsiteText(
    payload: unknown,
    modelSelection: WebsiteNewsTranslate["modelSelection"],
    prompt: string,
    operation: string,
    timeoutMs?: number,
  ) {
    return this.withWebsiteTranslationModel(modelSelection, (runtime, model) =>
      this.context.structuredText(
        runtime,
        model,
        prompt,
        payload,
        operation,
        timeoutMs,
      ),
    );
  }
  private async withWebsiteTranslationModel<T>(
    modelSelection: WebsiteNewsTranslate["modelSelection"],
    work: (runtime: ModelRuntime, model: Model<Api>) => Promise<T>,
    mode?: "news-translation",
  ) {
    const { settings, demo } = this.context.readState();
    if (demo) throw new Error("请先进入真实工作区并配置模型");
    if (
      modelSelection?.provider === "custom" &&
      (settings.provider !== "custom" ||
        settings.model !== modelSelection.model ||
        !settings.baseUrl)
    )
      throw new Error("请先在设置中保存自定义模型和接口地址");
    const selected = modelSelection
      ? {
          ...settings,
          ...modelSelection,
          baseUrl: modelSelection.provider === "custom" ? settings.baseUrl : "",
        }
      : settings;
    return this.context.trackTask(() =>
      this.context.auth.withRuntime(
        selected,
        async (runtime) => {
          const model = runtime.getModel(selected.provider, selected.model);
          if (!model) throw new Error("未找到翻译模型，请检查模型配置");
          return work(runtime, model);
        },
        mode,
      ),
    );
  }
  async writeWebsiteNews(
    brief: string,
    product: CatalogProduct,
    candidates: WebsiteNewsArticle[],
    referenceId?: number,
    {
      revision,
      progress,
      modelSelection,
    }: Pick<WebsiteNewsWrite, "revision" | "modelSelection"> & {
      progress?: (step: WebsiteNewsProgressStep) => void;
    } = {},
  ): Promise<WebsiteNewsWritten> {
    const { settings, company, demo } = this.context.readState();
    if (demo) throw new Error("请先进入真实工作区并配置模型");
    if (
      modelSelection?.provider === "custom" &&
      (settings.provider !== "custom" ||
        settings.model !== modelSelection.model ||
        !settings.baseUrl)
    )
      throw new Error("请先在设置中保存自定义模型和接口地址");
    const selected = modelSelection
      ? {
          ...settings,
          ...modelSelection,
          baseUrl: modelSelection.provider === "custom" ? settings.baseUrl : "",
        }
      : settings;
    return this.context.trackTask(() =>
      this.context.auth.withRuntime(selected, async (runtime) => {
        const model = runtime.getModel(selected.provider, selected.model);
        if (!model) throw new Error("请先在设置中配置可用的 AI 模型");
        const { name, category, details } = product;
        let reference = candidates.find(
          (article) => article.id === referenceId,
        );
        if (referenceId && !reference)
          throw new Error("指定的参考新闻已不在文章库中，请刷新后重新选择");
        if (!referenceId && candidates.length && !revision) {
          progress?.({ stage: "reference" });
          const output = await this.context.structuredText(
            runtime,
            model,
            websiteNewsReferencePrompt,
            {
              product: { name, category },
              brief,
              candidates: candidates.map(
                ({ id, slug, titleZh, titleEn, excerptEn, excerptZh }) => ({
                  id,
                  slug: slug.slice(0, 100),
                  titleZh: titleZh.slice(0, 100),
                  titleEn: titleEn.slice(0, 120),
                  excerpt: (excerptEn || excerptZh).slice(0, 180),
                }),
              ),
            },
            "选择参考新闻",
          );
          const chosen = output.replace(
            /^```(?:json)?\s*([\s\S]*?)\s*```$/i,
            "$1",
          );
          if (/^\d+$/.test(chosen))
            reference = candidates.find(
              (article) => article.id === Number(chosen),
            );
          if (!reference && chosen !== "null")
            throw new Error("AI 未能选出有效的参考新闻，请重试或手动指定");
        }
        progress?.({
          stage: "writing",
          referenceTitle:
            reference &&
            (reference.titleEn || reference.titleZh || reference.slug),
          revising: !!revision,
        });
        const suggestion = parseWebsiteNewsSuggestion(
          await this.context.structuredText(
            runtime,
            model,
            websiteNewsPrompt,
            {
              brief,
              revision,
              product: { name, category, details },
              reference: reference && {
                titleZh: reference.titleZh.slice(0, 300),
                titleEn: reference.titleEn.slice(0, 300),
                excerptZh: reference.excerptZh.slice(0, 1200),
                excerptEn: reference.excerptEn.slice(0, 1200),
                markdownZh: reference.markdownZh.slice(0, 20000),
                markdownEn: reference.markdownEn.slice(0, 20000),
              },
              company: {
                name: company.name,
                products: company.products.slice(0, 4000),
                advantages: company.advantages.slice(0, 2000),
              },
            },
            "生成新闻",
          ),
        );
        return reference
          ? { ...suggestion, referenceId: reference.id }
          : suggestion;
      }),
    );
  }
}
