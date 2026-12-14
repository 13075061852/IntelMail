import { type IpcMainInvokeEvent } from "electron";
import type { Composer } from "../agent.js";
import type { ProductCatalogCache } from "../website/product-catalog.js";
import type { WebsiteInquiries } from "../website/inquiries.js";
import type { SubscriptionThanks } from "../website/subscription-thanks.js";
import { subscriptionThanksConfigSchema } from "../../shared/website/subscription-thanks.js";
import { websiteInquiriesRequest } from "../../shared/website/inquiries.js";
import {
  websiteChatSuggestionRequest,
  websiteReplyRequestSchema,
} from "../../shared/website/reply-assistant.js";
import { chatRegionSamples } from "../../shared/website/chat-regions.js";
import {
  websiteNewsWrite,
  websiteNewsTranslate,
  websiteNewsTranslateBatch,
  websiteNewsIllustrate,
  websiteNewsImageData,
  type WebsiteNewsProgressStep,
} from "../../shared/website/news.js";
import {
  websiteCategoryTranslate,
  websiteProductTranslate,
} from "../../shared/website/product-languages.js";
import { generateWebsiteNewsImage } from "../website/news-image.js";
import type { SystemProxyResolver } from "../mail/network.js";
import type { Register } from "./router.js";

type Dependencies = {
  handle: Register;
  websiteInquiries: WebsiteInquiries;
  productCatalog: ProductCatalogCache;
  composer: Composer;
  resolveSystemProxy: SystemProxyResolver;
  thanks: SubscriptionThanks;
};

export function registerWebsite({
  handle,
  websiteInquiries,
  productCatalog,
  composer,
  resolveSystemProxy,
  thanks,
}: Dependencies) {
  handle("website:inquiries", async (data) => {
    const action = websiteInquiriesRequest.parse(data);
    const result = await websiteInquiries.run(action);
    if (
      (action.type === "product-save" || action.type === "product-delete") &&
      "catalog" in result
    )
      void productCatalog.refresh().catch(() => {});
    if (
      action.type === "login" ||
      action.type === "logout" ||
      !result.connected
    )
      thanks.connectionChanged();
    return "list" in result
      ? { ...result, editorScope: websiteInquiries.editorScope() }
      : result;
  });
  handle("website:subscription-thanks", () => thanks.status());
  handle("website:subscription-thanks-save", (data) =>
    thanks.configure(subscriptionThanksConfigSchema.parse(data)),
  );
  handle("website:reply-suggestion", (data) =>
    composer.website.suggestWebsiteReply(websiteReplyRequestSchema.parse(data)),
  );
  handle("website:chat-suggestion", (data) =>
    composer.website.suggestWebsiteChat(
      websiteChatSuggestionRequest.parse(data),
    ),
  );
  handle("website:chat-regions", (data) =>
    composer.website.identifyWebsiteChatRegions(chatRegionSamples.parse(data)),
  );
  handle("website:translate-news", (data) =>
    composer.website.translateWebsiteNews(websiteNewsTranslate.parse(data)),
  );
  handle("website:translate-news-batch", (data, event) => {
    const { requestId, ...request } = websiteNewsTranslateBatch.parse(data);
    return composer.website.translateWebsiteNewsBatch(
      request,
      (language, text) => {
        if (!event.sender.isDestroyed())
          event.sender.send("website:news-progress", {
            requestId,
            stage: "translation-ready",
            language,
            text,
          });
      },
    );
  });
  handle("website:translate-product", (data) =>
    composer.website.translateWebsiteProduct(
      websiteProductTranslate.parse(data),
    ),
  );
  handle("website:translate-category", (data) =>
    composer.website.translateWebsiteCategory(
      websiteCategoryTranslate.parse(data),
    ),
  );
  const reportNews =
    (event: IpcMainInvokeEvent, requestId: string) =>
    (step: WebsiteNewsProgressStep) => {
      if (!event.sender.isDestroyed())
        event.sender.send("website:news-progress", { requestId, ...step });
    };
  handle("website:write-news", async (data, event) => {
    const {
      requestId,
      productName,
      brief,
      referenceId,
      editingId,
      revision,
      modelSelection,
    } = websiteNewsWrite.parse(data);
    const progress = reportNews(event, requestId);
    progress({ stage: "sources" });
    const [product, result] = await Promise.all([
      productCatalog.forNews(productName),
      websiteInquiries.run({ type: "news" }),
    ]);
    if (!result.connected || !("articles" in result))
      throw new Error("请先登录网站后台，才能读取参考新闻");
    const candidates = referenceId
      ? result.articles
      : result.articles.filter(
          (article) =>
            article.status === "published" && article.id !== editingId,
        );
    return composer.website.writeWebsiteNews(
      brief,
      product,
      candidates,
      referenceId,
      { revision, progress, modelSelection },
    );
  });
  handle("website:illustrate-news", async (data, event) => {
    const request = websiteNewsIllustrate.parse(data);
    return generateWebsiteNewsImage(
      await productCatalog.forNews(request.productName),
      request,
      resolveSystemProxy,
      reportNews(event, request.requestId),
    );
  });
  handle("website:upload-news-image", (data) => {
    const payload = Buffer.from(
      websiteNewsImageData.parse(data).split(",")[1],
      "base64",
    );
    if (payload[0] !== 0xff || payload[1] !== 0xd8 || payload[2] !== 0xff)
      throw new Error("新闻配图不是有效的 JPEG 文件");
    return websiteInquiries.uploadNewsImage(new Uint8Array(payload));
  });
}
