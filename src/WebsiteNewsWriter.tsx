import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ImageIcon, Search, Sparkles } from "lucide-react";
import { validateWebsiteNewsTranslation, websiteNewsImageUrl, websiteNewsTargetLanguages, websiteNewsText, withWebsiteNewsText, type WebsiteNewsArticle, type WebsiteNewsDraft, type WebsiteNewsProgressStep, type WebsiteNewsWritten } from "../shared/website-news";
import { contentLanguageOptions } from "../shared/content-languages";
import { catalogCategoryName, catalogCategoryOptions, catalogProductMatches, catalogProductName } from "../shared/product-catalog";
import { connectedModels, connectedProviders, type AuthSnapshot, type ModelSelection } from "../shared/auth";
import { api } from "./bridge";
import { Dialog } from "./Dialog";
import { WebsiteNewsConversation, type NewsEntry, type NewsTurn } from "./WebsiteNewsConversation";
import { applyNewsMedia, newsImageLabels, planNewsShots, type NewsInlineImage, type NewsShot } from "../shared/website-news-layout";
import { ModelBalance } from "./ModelBalance";
import { Select } from "./Select";
import { WebsiteNewsPreviewPane } from "./WebsiteNewsPreview";

type Catalog = Awaited<ReturnType<typeof api.getProductCatalog>>;
type Picture = "gpt" | "product" | "none";
type GeneratedImage = { shot: NewsShot; src: string; assetId: string; uploadedUrl?: string };

function errorMessage(cause: unknown) {
  return (cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
}

function stepText(step: WebsiteNewsProgressStep) {
  switch (step.stage) {
    case "sources": return "正在读取产品资料和新闻库";
    case "reference": return "正在挑选相关的参考新闻";
    case "writing": {
      const action = step.revising ? "正在修改中文稿" : "正在撰写中文首稿";
      return step.referenceTitle ? `${action} · 参考《${step.referenceTitle}》` : action;
    }
    case "image-login": return "正在连接 GPT 图像生成";
    case "image-input": return "正在准备产品原图";
    case "image-generate": return "GPT 正在生成场景配图";
    case "image-preview": return "正在读取配图预览";
  }
}

export function WebsiteNewsWriter({ articles, editingId, draft, publicationDate, defaultModel, close, apply }: {
  articles: WebsiteNewsArticle[];
  editingId?: number;
  draft: WebsiteNewsDraft;
  publicationDate?: string;
  defaultModel: ModelSelection;
  close: () => void;
  apply: (article: WebsiteNewsDraft) => void;
}) {
  const [catalog, setCatalog] = useState<Catalog>();
  const [loading, setLoading] = useState(true);
  const [catalogError, setCatalogError] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [productName, setProductName] = useState("");
  const [referenceId, setReferenceId] = useState("");
  const [initialInstruction, setInitialInstruction] = useState("");
  const [picture, setPicture] = useState<Picture>("gpt");
  const [pending, setPending] = useState(false);
  const [suggestion, setSuggestion] = useState<WebsiteNewsWritten>();
  const [finalized, setFinalized] = useState<{ suggestion: WebsiteNewsWritten; mediaKey: string; article: WebsiteNewsDraft }>();
  const [imageCount, setImageCount] = useState(3);
  const [images, setImages] = useState<GeneratedImage[]>([]);
  const [excludedRoles, setExcludedRoles] = useState<NewsShot["role"][]>([]);
  const [turns, setTurns] = useState<NewsTurn[]>([]);
  const [auth, setAuth] = useState<AuthSnapshot>();
  const [authError, setAuthError] = useState(false);
  const [authAttempt, setAuthAttempt] = useState(0);
  const [modelKey, setModelKey] = useState("");
  const [usageVersion, setUsageVersion] = useState(0);
  const [pane, setPane] = useState<"chat" | "preview">("chat");
  const [brokenImages, setBrokenImages] = useState<ReadonlySet<string>>(() => new Set());
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const currentRequest = useRef<string | undefined>(undefined);

  const load = useCallback(async () => {
    setLoading(true);
    setCatalogError("");
    try {
      const result = await api.getProductCatalog();
      if (mounted.current) setCatalog(result);
    } catch (cause) {
      if (mounted.current) setCatalogError(errorMessage(cause));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    void api.getCachedProductCatalog()
      .then((cached) => { if (active && cached) setCatalog((current) => current ?? cached); })
      .catch(() => {});
    void load();
    return () => { active = false; mounted.current = false; };
  }, [load]);

  useEffect(() => {
    let active = true;
    void api.getAuth().then((snapshot) => {
      if (active) setAuth(snapshot);
    }).catch(() => { if (active) setAuthError(true); });
    return () => { active = false; };
  }, [authAttempt]);

  const modelOptions = useMemo(() => connectedProviders(auth).flatMap((provider) =>
    connectedModels(auth, provider.id)
      .filter((item) => provider.id !== "custom" || (defaultModel.provider === "custom" && item.id === defaultModel.model))
      .map((item) => ({
        value: JSON.stringify([provider.id, item.id]),
        provider: provider.id,
        model: item.id,
        label: item.name || item.id,
        accountId: provider.accounts.find((account) => account.active)?.id,
      })),
  ), [auth, defaultModel.provider, defaultModel.model]);
  const model = modelOptions.find((option) => option.value === modelKey) ??
    modelOptions.find((option) => option.provider === defaultModel.provider && option.model === defaultModel.model) ??
    modelOptions[0];

  function addEntry(id: string, entry: NewsEntry) {
    setTurns((history) => history.map((turn) =>
      turn.id === id ? { ...turn, entries: [...turn.entries, entry] } : turn,
    ));
  }

  useEffect(() => api.onWebsiteNewsProgress((step) => {
    if (step.requestId === currentRequest.current)
      addEntry(step.requestId, { type: "step", text: stepText(step) });
  }), []);

  const products = catalog?.items ?? [];
  const selected = products.find((item) => item.name === productName);
  const productUrl = selected?.imageUrl && websiteNewsImageUrl(selected.imageUrl);
  const categories = catalogCategoryOptions(products);
  const keyword = query.trim().toLowerCase();
  const visibleProducts = products.filter((product) =>
    (!category || product.category === category) && catalogProductMatches(product, keyword),
  );
  const references = useMemo(() => articles.filter((article) => article.id !== editingId)
    .toSorted((a, b) => b.publishedAt.localeCompare(a.publishedAt) || b.id - a.id), [articles, editingId]);
  const plan = useMemo(() => suggestion ? planNewsShots(suggestion, imageCount) : [], [suggestion, imageCount]);
  const activeImages = useMemo(() => plan.flatMap((shot) => {
    const image = images.find((item) => item.shot.role === shot.role);
    return image ? [{ ...image, shot }] : [];
  }), [images, plan]);
  const adoptedImages = useMemo(() => activeImages.filter(({ shot }) => !excludedRoles.includes(shot.role)), [activeImages, excludedRoles]);
  const mediaKey = JSON.stringify([picture, draft.coverUrl, productUrl, ...adoptedImages.map(({ assetId }) => assetId)]);
  const confirmed = finalized?.suggestion === suggestion && finalized?.mediaKey === mediaKey ? finalized.article : undefined;
  const remainingLanguages = websiteNewsTargetLanguages.filter((language) => !confirmed || !websiteNewsText(confirmed, language).title.trim());
  const preview = useMemo(() => {
    if (!suggestion) return undefined;
    const localImages = new Map<string, string>();
    const inline: NewsInlineImage[] = [];
    let coverUrl: string | undefined;
    if (picture === "gpt") {
      for (const image of adoptedImages) {
        const url = `https://news-preview.invalid/${image.assetId}.jpg`;
        localImages.set(url, image.src);
        if (image.shot.role === "cover") coverUrl = url;
        else inline.push({ shot: image.shot, url });
      }
    }
    return {
      localImages,
      article: { ...suggestion, titleEn: "", excerptEn: "", markdownEn: "", ...applyNewsMedia(suggestion, draft.coverUrl, {
        coverUrl, inline, productUrl: picture === "none" ? undefined : productUrl || undefined,
      }) },
    };
  }, [adoptedImages, draft.coverUrl, picture, productUrl, suggestion]);
  const locked = pending || !!suggestion;
  const canWrite = !!selected && !!model && (!!suggestion || picture !== "product" || !!productUrl);
  const canFinalize = !!suggestion && !!selected &&
    (picture !== "product" || !!productUrl) && (picture !== "gpt" || adoptedImages.length > 0);
  const dismiss = () => { if (!inFlight.current) close(); };

  function startTurn(instruction: string) {
    const id = crypto.randomUUID();
    currentRequest.current = id;
    inFlight.current = true;
    setPending(true);
    setTurns((history) => [...history, { id, instruction, entries: [] }]);
    return id;
  }

  function finishTurn() {
    currentRequest.current = undefined;
    inFlight.current = false;
    if (mounted.current) setPending(false);
  }

  async function generate(mode: "text" | "image" = "text", instruction = "", targetRole?: NewsShot["role"]) {
    if (!selected || inFlight.current || (mode === "text" && !model)) return;
    setPane("chat");
    const initial = !suggestion;
    const id = startTurn(mode === "image" ? "生成新闻配图" : initial
      ? [`为 ${catalogProductName(selected)} 写一篇新闻`, instruction].filter(Boolean).join("\n\n")
      : instruction);
    try {
      let result = suggestion;
      if (mode === "text" && model) {
        result = await api.writeWebsiteNews({
          requestId: id, productName, editingId,
          brief: initial ? instruction : initialInstruction.trim(),
          referenceId: suggestion ? suggestion.referenceId : referenceId ? Number(referenceId) : undefined,
          revision: suggestion ? { instruction, draft: suggestion } : undefined,
          modelSelection: { provider: model.provider, model: model.model },
        }).finally(() => {
          if (mounted.current) setUsageVersion((value) => value + 1);
        });
        if (!mounted.current) return;
        setSuggestion(result);
        addEntry(id, { type: "draft", draft: result });
        if (initial && picture === "product" && productUrl)
          addEntry(id, { type: "image", src: productUrl, label: "文章使用的产品原图" });
      }
      if (result && (mode === "image" || (initial && picture === "gpt"))) {
        const slots = planNewsShots(result, imageCount);
        const missing = slots.filter((shot) => !images.some((item) => item.shot.role === shot.role));
        const batch = targetRole ? slots.filter((shot) => shot.role === targetRole) :
          missing.length ? missing : slots;
        for (const [index, shot] of batch.entries()) {
          if (!mounted.current) return;
          const label = newsImageLabels[shot.role];
          const placement = shot.section || (shot.role !== "cover" ? "正文末尾" : "");
          addEntry(id, { type: "step", text: `正在生成 ${index + 1}/${batch.length} · ${label}${placement ? ` · ${placement}` : ""}` });
          try {
            const src = await api.illustrateWebsiteNews({
              requestId: id, productName, titleZh: result.titleZh, excerptZh: result.excerptZh,
              shot: { role: shot.role, section: shot.section, context: shot.context },
            });
            if (!mounted.current) return;
            const assetId = `${id}-${shot.role}`;
            setImages((previous) => [...previous.filter((item) => item.shot.role !== shot.role), { shot, src, assetId }]);
            addEntry(id, { type: "image", src, assetId, label: placement ? `${label} · ${placement}` : label, generated: true, role: shot.role });
          } catch (cause) {
            if (mounted.current) addEntry(id, { type: "error", text: `${label}：${errorMessage(cause)}` });
          }
        }
      }
    } catch (cause) {
      if (mounted.current) addEntry(id, { type: "error", text: errorMessage(cause) });
    } finally {
      finishTurn();
    }
  }

  async function finalize() {
    if (!suggestion || !canFinalize || !model || !remainingLanguages.length || inFlight.current) return;
    const id = startTurn(confirmed ? "重试未完成译文" : "确认中文定稿并翻译");
    try {
      let article = confirmed;
      if (!article) {
        let coverUrl: string | undefined;
        const inline: NewsInlineImage[] = [];
        if (picture === "gpt") {
          for (const [index, image] of adoptedImages.entries()) {
            addEntry(id, { type: "step", text: `正在准备配图 ${index + 1}/${adoptedImages.length} · ${newsImageLabels[image.shot.role]}` });
            const url = image.uploadedUrl ?? await api.uploadWebsiteNewsImage(image.src);
            if (!mounted.current) return;
            setImages((previous) => previous.map((item) => item.assetId === image.assetId ? { ...item, uploadedUrl: url } : item));
            if (image.shot.role === "cover") coverUrl = url;
            else inline.push({ shot: image.shot, url });
          }
        }
        const { referenceId: _referenceId, ...chinese } = suggestion;
        article = { ...draft, ...chinese, titleEn: "", excerptEn: "", markdownEn: "", translations: undefined,
          ...applyNewsMedia(suggestion, draft.coverUrl, { coverUrl, inline, productUrl: picture === "none" ? undefined : productUrl || undefined }),
        };
        setFinalized({ suggestion, mediaKey, article });
      }
      const source = websiteNewsText(article, "zh");
      const modelSelection = { provider: model.provider, model: model.model };
      for (const [index, language] of remainingLanguages.entries()) {
        const label = contentLanguageOptions.find(({ value }) => value === language)!.label;
        addEntry(id, { type: "step", text: `正在生成${label}（${index + 1}/${remainingLanguages.length}）` });
        try {
          const result = await api.translateWebsiteNews({ source, targetLanguage: language, modelSelection });
          if (!mounted.current) return;
          article = withWebsiteNewsText(article, language, validateWebsiteNewsTranslation(source, result));
          setFinalized({ suggestion, mediaKey, article });
        } catch (cause) {
          if (!mounted.current) return;
          addEntry(id, { type: "error", text: `${label}生成失败：${errorMessage(cause)}` });
        }
      }
      if (mounted.current) {
        const ready = websiteNewsTargetLanguages.filter((language) => websiteNewsText(article, language).title.trim()).length;
        addEntry(id, { type: "step", text: `已生成 ${ready}/${websiteNewsTargetLanguages.length} 种译文` });
        setUsageVersion((value) => value + 1);
      }
    } catch (cause) {
      if (mounted.current) addEntry(id, { type: "error", text: errorMessage(cause) });
    } finally {
      finishTurn();
    }
  }

  return (
    <Dialog title="AI 写新闻" className="website-news-writer" close={dismiss}>
      <div className="website-news-writer-body">
        <div className="website-news-segment website-news-workbench-switch" role="group" aria-label="写作工作区">
          <button type="button" aria-pressed={pane === "preview"} onClick={() => setPane("preview")}>文章预览</button>
          <button type="button" aria-pressed={pane === "chat"} onClick={() => setPane("chat")}>AI 对话</button>
        </div>
        <div className="website-news-writer-grid" data-pane={pane} data-product-locked={locked}>
          <aside className="website-news-writer-sidebar">
          <section className="website-news-product-picker" aria-label="选择产品">
            {locked && selected ? <div className="website-news-selected-product">
              {productUrl && !brokenImages.has(productUrl) &&
                <img className="website-news-selected-product-image" src={productUrl} alt="产品图片" referrerPolicy="no-referrer"
                  onError={() => setBrokenImages((values) => new Set(values).add(productUrl))} />}
              <div>
                <strong>{catalogProductName(selected)}</strong>
                <small>{catalogCategoryName(selected)}</small>
                {(selected.detailsZh || selected.details) && <p>{selected.detailsZh || selected.details}</p>}
              </div>
            </div> : <>
            <div className="website-news-product-filters">
              <label className="website-inquiries-search">
                <Search size={15} aria-hidden="true" />
                <input type="search" aria-label="搜索产品" placeholder="搜索产品" value={query} onChange={(event) => setQuery(event.target.value)} />
              </label>
              <label>
                <select aria-label="产品分类" value={category} onChange={(event) => setCategory(event.target.value)}>
                  <option value="">全部分类</option>
                  {categories.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
            </div>
            <ul className="website-news-product-list">
              {visibleProducts.map((product) => {
                const src = product.imageUrl && websiteNewsImageUrl(product.imageUrl);
                return <li key={product.name}>
                  <button type="button" disabled={locked} aria-pressed={productName === product.name} onClick={() => {
                    setProductName(product.name);
                    if (!src && picture === "product") setPicture("gpt");
                  }}>
                    <span className="website-news-product-thumb">
                      {src && !brokenImages.has(src) ?
                        <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer"
                          onError={() => setBrokenImages((values) => new Set(values).add(src))} /> :
                        <ImageIcon size={19} aria-hidden="true" />}
                    </span>
                    <span><strong>{catalogProductName(product)}</strong><small>{catalogCategoryName(product)}</small></span>
                  </button>
                </li>;
              })}
              {!visibleProducts.length && <li className="website-news-product-empty">
                {loading ? "正在读取产品…" : catalogError ? "产品目录暂不可用" : "暂无匹配产品"}
              </li>}
            </ul>
            {catalogError && <div className="website-news-catalog-error">
              <span role="status">{catalogError}</span>
              <button type="button" className="button" disabled={pending || loading} onClick={() => void load()}>重新加载</button>
            </div>}
            </>}
          </section>
          <section className="website-news-writing-fields" aria-label="写作设置">
            <label>参考新闻
              <select value={referenceId} disabled={locked} onChange={(event) => setReferenceId(event.target.value)}>
                <option value="">由 AI 从已发布新闻中选择</option>
                {references.map((article) => <option key={article.id} value={article.id}>
                  {article.publishedAt.slice(0, 10)} · {article.titleZh || article.titleEn || article.slug}{article.status === "draft" ? "（草稿）" : ""}
                </option>)}
              </select>
            </label>
            <label>文章配图
              <select value={picture} disabled={pending} onChange={(event) => {
                const next = event.target.value as Picture;
                setPicture(next);
                if (suggestion && next === "product" && productUrl) {
                  const id = crypto.randomUUID();
                  setTurns((history) => [...history, { id, instruction: "使用产品原图", entries: [
                    { type: "image", src: productUrl, label: "文章使用的产品原图" },
                  ] }]);
                }
              }}>
                <option value="gpt">GPT 生成场景配图</option>
                <option value="product" disabled={!productUrl}>使用产品原图</option>
                <option value="none">仅生成文章</option>
              </select>
            </label>
            {picture === "gpt" &&
              <label>生成张数
                <select value={imageCount} disabled={pending} onChange={(event) => setImageCount(Number(event.target.value))}>
                  <option value={2}>2 张 · 封面 + 正文 1 张</option>
                  <option value={3}>3 张 · 封面 + 正文 2 张</option>
                  <option value={4}>4 张 · 封面 + 正文 3 张</option>
                </select>
              </label>
            }
            {suggestion && picture === "gpt" && <button type="button" className="button" disabled={pending} onClick={() => void generate("image")}>
                <Sparkles size={14} aria-hidden="true" />{activeImages.length === imageCount ? "重新生成整组" : activeImages.length ? "补齐剩余配图" : "生成配图"}
              </button>}
          </section>
          </aside>
          <WebsiteNewsPreviewPane writer article={confirmed ?? preview?.article} publicationDate={publicationDate}
            localImages={confirmed ? undefined : preview?.localImages} busy={pending} />
          <WebsiteNewsConversation turns={turns} pending={pending} hasDraft={!!suggestion} canWrite={canWrite}
            initialInstruction={initialInstruction} onInitialInstructionChange={setInitialInstruction}
            canIllustrate={picture === "gpt" && !!suggestion}
            modelControls={<>
              <Select className="website-news-chat-model" ariaLabel="写作模型"
                options={modelOptions.length ? modelOptions : [{
                  value: "",
                  label: authError ? "模型读取失败" : auth ? "请在设置中登录模型" : "正在读取模型…",
                }]}
                value={model?.value ?? ""} disabled={pending || !modelOptions.length}
                menuMinWidth={205} onChange={setModelKey} />
              {authError && <button type="button" className="text-button" onClick={() => {
                setAuthError(false); setAuthAttempt((value) => value + 1);
              }}>重试</button>}
              {model?.accountId && <ModelBalance key={`${model.provider}:${model.accountId}`}
                providerId={model.provider} accountId={model.accountId} usageVersion={usageVersion} />}
            </>}
            imageRoles={plan.map((shot) => shot.role)}
            chosenImage={(role, assetId) => activeImages.some((item) => item.assetId === assetId)
              ? !excludedRoles.includes(role) : undefined}
            toggleImage={(role) => setExcludedRoles((previous) => previous.includes(role)
              ? previous.filter((item) => item !== role) : [...previous, role])}
            retryImage={(role) => void generate("image", "", role)}
            actions={canFinalize && <>
              {remainingLanguages.length > 0 && <button type="button" className="button primary" disabled={!model}
                onClick={() => void finalize()}>{confirmed ? "重试未完成译文" : "确认中文定稿并翻译"}</button>}
              {confirmed && <button type="button" className={remainingLanguages.length ? "button" : "button primary"}
                onClick={() => apply(confirmed)}>{remainingLanguages.length ? "填入现有版本" : "填入文章"}</button>}
            </>}
            ask={(instruction) => void generate("text", instruction)} />
        </div>
      </div>
    </Dialog>
  );
}
