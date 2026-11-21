import { ChevronRight, ImagePlus, Package, Pencil, Plus, Save, Search, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { contentLanguage, contentLanguageOptions, type ContentLanguage } from "../shared/content-languages";
import type { ModelSelection } from "../shared/auth";
import { catalogEntryFor, type CatalogEntry, type ProductProfile, type WebsiteAdminAction, type WebsiteCatalog } from "../shared/website-admin";
import { websiteNewsImageUrl } from "../shared/website-news";
import { readWebsiteProductGallery, serializeWebsiteProductGallery } from "../shared/website-product-gallery";
import { productTranslationTargets, websiteProductText, withWebsiteProductText, type ProductLanguageText } from "../shared/website-product-languages";
import { api } from "./bridge";
import { Dialog } from "./Dialog";
import { Select } from "./Select";
import { websiteAdminError } from "./WebsiteAdminError";
import "./website-admin.css";
import "./website-products.css";

const nameOf = (row: CatalogEntry["product"]) => row.name_zh || row.name_en || row.slug;
const emptyProfile = (slug: string): ProductProfile => ({
  slug, code: "", subtitle_zh: "", subtitle_en: "", highlights_zh: "[]", highlights_en: "[]",
  feature_title_zh: "", feature_title_en: "", feature_body_zh: "", feature_body_en: "",
  specs_zh: "[]", specs_en: "[]", gallery_json: "{}",
});

const imageTypes = ["image/jpeg", "image/png", "image/webp"] as const;
type ImageType = typeof imageTypes[number];
type ProductRow = CatalogEntry["product"];
const editorLanguages = contentLanguageOptions.map((option) =>
  option.value === "zh" ? { ...option, label: "简体中文（主稿）" } : option);
const materialLabels = {
  zh: "材料", en: "Material", fr: "Matériau", es: "Material", de: "Material",
  pt: "Material", ja: "素材", ko: "소재",
} satisfies Record<ContentLanguage, string>;
const materialPattern = /^(?:材料|材质|面料|素材|材質|生地|소재|재질|materials?|matériaux?|matériau|werkstoff|materiales|materiais)$/i;

function CategoryColumn({ title, rows, selected, count, busy, onSelect, onAdd, onEdit }: {
  title: string; rows: ProductRow[]; selected: string; count: (slug: string) => number; busy: boolean;
  onSelect: (slug: string) => void; onAdd: () => void; onEdit: () => void;
}) {
  return <section className="website-product-category" aria-label={title}>
    <header className="website-admin-toolbar">
      <strong>{title}</strong>
      <div className="website-product-actions">
        <button type="button" className="icon-button" disabled={busy || !selected} title={`编辑${title}`}
          aria-label={`编辑${title}`} onClick={onEdit}><Pencil size={14} /></button>
        <button type="button" className="icon-button" disabled={busy} title={`新建${title}`}
          aria-label={`新建${title}`} onClick={onAdd}><Plus size={16} /></button>
      </div>
    </header>
    <div className="website-admin-list">
      {rows.map((row) => <button key={row.slug} type="button" className="website-product-category-row"
        aria-pressed={selected === row.slug} disabled={busy} onClick={() => onSelect(row.slug)}>
        <span><strong>{nameOf(row)}</strong>{row.name_zh && <small>{row.name_en}</small>}</span>
        <span className="website-product-count">{count(row.slug)}</span>
      </button>)}
      {!rows.length && <p className="website-admin-empty">暂无分类</p>}
    </div>
  </section>;
}

export function WebsiteProductsPanel({ refresh, disconnected, defaultModel }: {
  refresh: number; disconnected: () => void; defaultModel: ModelSelection;
}) {
  const [catalog, setCatalog] = useState<WebsiteCatalog>();
  const [selection, setSelection] = useState<{ previous: CatalogEntry | null; entry: CatalogEntry }>();
  const [query, setQuery] = useState("");
  const [topChoice, setTopChoice] = useState<string>();
  const [secondChoice, setSecondChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error?: string; status?: string }>({});
  const [language, setLanguage] = useState<ContentLanguage>("zh");
  const [translationConfirm, setTranslationConfirm] = useState(false);
  const [translationProgress, setTranslationProgress] = useState("");
  const inFlight = useRef(false);
  const translationJob = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => { translationJob.current?.abort(); }, []);
  const dirty = !!selection && JSON.stringify(selection.entry) !== JSON.stringify(selection.previous);
  const draft = selection?.entry;
  const profile = draft?.profile ?? emptyProfile(draft?.product.slug ?? "");
  const gallery = readWebsiteProductGallery(profile.gallery_json);

  async function request(action: WebsiteAdminAction, replaceAt?: number, savedStatus = "已保存到网站") {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFeedback({});
    try {
      const result = await api.websiteInquiries(action);
      if (!result.connected) { disconnected(); return; }
      if ("catalog" in result) {
        setCatalog(result.catalog);
        if (action.type === "product-save") {
          const saved = catalogEntryFor(result.catalog, action.entry.product.slug);
          if (saved) setSelection({ previous: saved, entry: saved });
          if (saved && !action.previous && !saved.profile) {
            if (!saved.product.parent_slug) chooseTop(saved.product.slug);
            else setSecondChoice(saved.product.slug);
          }
          setFeedback({ status: savedStatus });
        } else if (action.type === "product-delete") {
          setSelection(undefined);
          setFeedback({ status: "已从网站删除" });
        } else if (!dirty && draft) {
          const latest = catalogEntryFor(result.catalog, draft.product.slug);
          setSelection(latest ? { previous: latest, entry: latest } : undefined);
        }
      } else if ("productImage" in result) {
        const replaced = replaceAt === undefined ? undefined : gallery.images[replaceAt];
        const images = replaced === undefined ? [...gallery.images, result.productImage] :
          gallery.images.map((image, index) => index === replaceAt ? result.productImage : image);
        updateGallery(images, gallery.scenes.map((image) => image === replaced ? result.productImage : image));
        setFeedback({ status: "图片已上传，保存商品后更新到网站" });
      }
    } catch (cause) {
      setFeedback({ error: websiteAdminError(cause) });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const load = useEffectEvent(() => { void request({ type: "product-catalog" }); });
  useEffect(() => { load(); }, [refresh]);

  function patchProduct(patch: Partial<CatalogEntry["product"]>) {
    setSelection((current) => current && ({
      ...current, entry: { ...current.entry, product: { ...current.entry.product, ...patch } },
    }));
    setFeedback({});
  }

  function patchProfile(patch: Partial<ProductProfile>) {
    setSelection((current) => {
      if (!current) return current;
      return { ...current, entry: { ...current.entry, profile: { ...profile, ...patch, slug: current.entry.product.slug } } };
    });
    setFeedback({});
  }

  function openProduct(slug: string) {
    if (!catalog || busy || selection?.previous?.product.slug === slug ||
      (dirty && !window.confirm("放弃当前商品的未保存修改？"))) return;
    const next = catalogEntryFor(catalog, slug);
    if (!next) return;
    setSelection({ previous: next, entry: next });
    setLanguage("zh");
    setFeedback({});
  }

  function addProduct(asCategory: boolean, parent: string | null) {
    if (!catalog || busy || (dirty && !window.confirm("放弃当前记录的未保存修改？"))) return;
    setSelection({ previous: null, entry: {
      product: { slug: "", parent_slug: parent, sort_order: Math.max(0, ...catalog.products
        .filter((row) => row.parent_slug === parent).map((row) => row.sort_order)) + 1, name_zh: "", name_en: "", is_listed: 1 },
      profile: asCategory ? undefined : emptyProfile(""),
    } });
    setLanguage("zh");
    setFeedback({});
  }

  function patchText(patch: Partial<ProductLanguageText>) {
    setSelection((current) => current && {
      ...current, entry: withWebsiteProductText(current.entry, current.entry.profile ?? profile, language, patch),
    });
    setFeedback({});
  }

  async function generateTranslations() {
    if (!selection || !draft || inFlight.current) return;
    const source = websiteProductText(draft, "zh");
    if (!source.name.trim()) return;
    const job = new AbortController();
    translationJob.current = job;
    inFlight.current = true;
    setBusy(true);
    setTranslationConfirm(false);
    setFeedback({});
    const failed: string[] = [];
    let firstFailure = "";
    let updated = draft;
    try {
      for (const [index, targetLanguage] of productTranslationTargets.entries()) {
        const label = contentLanguageOptions.find((option) => option.value === targetLanguage)!.label;
        setTranslationProgress(`正在生成${label}（${index + 1}/${productTranslationTargets.length}）`);
        try {
          const text = await api.translateWebsiteProduct({ source, targetLanguage, modelSelection: defaultModel });
          if (job.signal.aborted) return;
          updated = withWebsiteProductText(updated, updated.profile ?? profile, targetLanguage, text);
          setSelection({ previous: selection.previous, entry: updated });
        } catch (cause) {
          if (job.signal.aborted) return;
          failed.push(label);
          firstFailure ||= websiteAdminError(cause);
        }
      }
    } finally {
      translationJob.current = undefined;
      inFlight.current = false;
      setBusy(false);
      setTranslationProgress("");
    }
    const count = productTranslationTargets.length - failed.length;
    if (!count) { setFeedback({ error: firstFailure }); return; }
    const outcome = failed.length ? `，${failed.join("、")}生成失败` : "";
    if (selection.previous) {
      await request({ type: "product-save", previous: selection.previous, entry: updated }, undefined,
        `已同步 ${count} 种译文${outcome}`);
    } else {
      setFeedback({ status: `已填入 ${count} 种译文${outcome}，新建商品后同步` });
    }
  }

  const rows = [...(catalog?.products ?? [])].sort((a, b) => a.sort_order - b.sort_order);
  const rowsBySlug = new Map(rows.map((row) => [row.slug, row]));
  const parents = new Set(rows.map((row) => row.parent_slug));
  const profiles = new Map(catalog?.profiles.map((row) => [row.slug, row]));
  const categories = rows.filter((row) => parents.has(row.slug) || (!row.parent_slug && !profiles.has(row.slug)) ||
    (row.parent_slug && !profiles.has(row.slug) && !rowsBySlug.get(row.parent_slug)?.parent_slug));
  const categorySlugs = new Set(categories.map((row) => row.slug));
  const topCategories = categories.filter((row) => !row.parent_slug);
  const top = topChoice === "" || topCategories.some((row) => row.slug === topChoice) ? topChoice ?? "" : topCategories[0]?.slug ?? "";
  const secondCategories = top ? categories.filter((row) => belongsTo(row.slug, top)) : [];
  const second = secondCategories.some((row) => row.slug === secondChoice) ? secondChoice : "";
  const category = second || top;
  const products = rows.filter((row) => !categorySlugs.has(row.slug));
  function chooseTop(slug: string) {
    setTopChoice(slug);
    setSecondChoice("");
  }
  function belongsTo(slug: string, categorySlug: string) {
    const visited = new Set<string>();
    let parent = rowsBySlug.get(slug)?.parent_slug;
    while (parent && !visited.has(parent)) {
      if (parent === categorySlug) return true;
      visited.add(parent);
      parent = rowsBySlug.get(parent)?.parent_slug;
    }
    return false;
  }
  const needle = query.trim().toLowerCase();
  const filtered = products.filter((row) =>
    (!category || belongsTo(row.slug, category)) &&
    (!needle || `${row.name_zh} ${row.name_en} ${row.slug} ${profiles.get(row.slug)?.code ?? ""}`.toLowerCase().includes(needle)));
  const isCategory = !!draft && (selection?.previous
    ? categories.some((row) => row.slug === draft.product.slug)
    : !draft.profile);
  const localizedText = draft && websiteProductText(draft, language);
  const specs = localizedText?.specs ?? [];
  const materialIndex = specs.findIndex(({ label }) => materialPattern.test(label.trim()));
  function updateGallery(images: string[], scenes = gallery.scenes) {
    patchProfile({ gallery_json: serializeWebsiteProductGallery(gallery.fields, images, scenes) });
  }

  function moveImage(index: number, direction: -1 | 1) {
    const target = index + direction;
    const images = [...gallery.images];
    if (target < 0 || target >= images.length) return;
    [images[index], images[target]] = [images[target], images[index]];
    updateGallery(images);
  }

  async function uploadImage(file?: File, replaceAt?: number) {
    if (!file || inFlight.current) return;
    const mime = imageTypes.find((format): format is ImageType => format === file.type);
    if (!mime || file.size < 1 || file.size > 20 * 1024 * 1024) {
      setFeedback({ error: "请选择不超过 20 MB 的 JPG、PNG 或 WebP 图片。" });
      return;
    }
    inFlight.current = true;
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      inFlight.current = false;
      await request({ type: "product-image", name: file.name.slice(-200), mime, bytes }, replaceAt);
    } catch (cause) {
      inFlight.current = false;
      setBusy(false);
      setFeedback({ error: websiteAdminError(cause) });
    }
  }
  const addTop = () => addProduct(true, null);
  const addSecond = () => addProduct(true, top);
  const countProducts = (slug: string) => products.filter((row) => belongsTo(row.slug, slug)).length;
  const settings = draft && <div className="website-product-fields">
    <label>SEO 地址<input required maxLength={200} pattern={selection?.previous ? undefined : "[a-z0-9]+(-[a-z0-9]+)*"}
      value={draft.product.slug} readOnly={!!selection?.previous}
      onChange={(event) => patchProduct({ slug: event.target.value })} /></label>
    <label htmlFor="website-product-parent">上级分类
      <select id="website-product-parent" value={draft.product.parent_slug ?? ""}
        onChange={(event) => patchProduct({ parent_slug: event.target.value || null })}>
        <option value="">无</option>
        {categories.filter((row) => row.slug !== draft.product.slug && !belongsTo(row.slug, draft.product.slug))
          .map((row) => <option key={row.slug} value={row.slug}>{nameOf(row)}</option>)}
      </select>
    </label>
    <label>排序<input type="number" step="1" value={draft.product.sort_order}
      onChange={(event) => patchProduct({ sort_order: Number(event.target.value) })} /></label>
    {(isCategory || !selection?.previous) && <label className="website-product-listed">
      <input type="checkbox" checked={!!draft.product.is_listed}
        onChange={(event) => patchProduct({ is_listed: Number(event.target.checked) })} /> 在网站展示
    </label>}
  </div>;

  return (
    <>
      {feedback.error && <p className="website-inquiries-error" role="alert">{feedback.error}</p>}
      <div className="website-admin-grid website-products-workbench">
        <CategoryColumn title="一级分类" rows={topCategories} selected={top} count={(slug) => categories.filter((row) => row.parent_slug === slug).length}
          busy={busy || !catalog} onSelect={chooseTop} onAdd={addTop} onEdit={() => openProduct(top)} />
        <CategoryColumn title="二级分类" rows={secondCategories} selected={second} count={countProducts}
          busy={busy || !top} onSelect={(slug) => setSecondChoice(second === slug ? "" : slug)}
          onAdd={addSecond} onEdit={() => openProduct(second)} />
        <aside className="website-admin-rail website-products-rail" aria-label="网站商品列表">
          <header className="website-admin-toolbar">
            <strong>商品列表</strong>
            <button className="button" type="button" disabled={busy || !catalog}
              onClick={() => addProduct(false, category || categories.find((row) => row.parent_slug)?.slug || null)}>
              <Plus size={14} /> 新建
            </button>
          </header>
          <div className="website-product-compact-filters">
            <div>
              <Select ariaLabel="一级分类" value={top} onChange={chooseTop} disabled={busy} options={[
                { value: "", label: "全部一级分类" }, ...topCategories.map((row) => ({ value: row.slug, label: nameOf(row) })),
              ]} />
              <button className="icon-button" type="button" aria-label="编辑一级分类" disabled={busy || !top} onClick={() => openProduct(top)}><Pencil size={14} /></button>
              <button className="icon-button" type="button" aria-label="新建一级分类" disabled={busy || !catalog} onClick={addTop}><Plus size={15} /></button>
            </div>
            <div>
              <Select ariaLabel="二级分类" value={second} onChange={setSecondChoice} disabled={busy || !top} options={[
                { value: "", label: "全部二级分类" }, ...secondCategories.map((row) => ({ value: row.slug, label: nameOf(row) })),
              ]} />
              <button className="icon-button" type="button" aria-label="编辑二级分类" disabled={busy || !second} onClick={() => openProduct(second)}><Pencil size={14} /></button>
              <button className="icon-button" type="button" aria-label="新建二级分类" disabled={busy || !top} onClick={addSecond}><Plus size={15} /></button>
            </div>
          </div>
          <div className="website-product-search">
            <label className="website-inquiries-search">
              <Search size={15} aria-hidden="true" />
              <input type="search" aria-label="搜索商品" placeholder="搜索名称、型号或 SEO 地址" value={query}
                onChange={(event) => setQuery(event.target.value)} />
            </label>
          </div>
          {(top || second) && <button className="text-button website-product-all" type="button" onClick={() => chooseTop("")}>
            全部商品 <ChevronRight size={13} />
          </button>}
          <div className="website-admin-list">
            {filtered.map((row) => {
              const gallery = readWebsiteProductGallery(profiles.get(row.slug)?.gallery_json ?? "");
              const image = websiteNewsImageUrl(gallery.images[0] ?? "");
              return <button className="website-admin-item website-product-item" type="button" key={row.slug} disabled={busy}
                aria-current={selection?.previous?.product.slug === row.slug} onClick={() => openProduct(row.slug)}>
                {image ? <img src={image} loading="lazy" alt="" /> : <span className="website-product-icon"><Package size={18} /></span>}
                <span><strong>{nameOf(row)}</strong><small>{profiles.get(row.slug)?.code || row.slug}</small></span>
                {!row.is_listed && <span className="website-admin-badge">下架</span>}
              </button>;
            })}
            {!filtered.length && <p className="website-admin-empty">{catalog ? "暂无匹配的商品" : "正在读取网站商品…"}</p>}
          </div>
          <footer className="website-product-total">{filtered.length} 个商品</footer>
        </aside>
        {!draft || !selection ? <div className="website-admin-empty"><Package size={23} />选择要编辑的商品或分类</div> : (
          <form className="website-admin-detail" aria-label="网站商品编辑" onSubmit={(event) => {
            event.preventDefault();
            if (!dirty || busy) return;
            const product = { ...draft.product, slug: draft.product.slug.trim() };
            const entry = { product, profile: draft.profile && { ...draft.profile, slug: product.slug } };
            void request({ type: "product-save", entry, previous: selection.previous });
          }}>
            <header className="website-admin-toolbar">
              <strong>{isCategory ? "分类详情" : "商品详情"}</strong>
              {selection.previous && <span className="website-product-current" title={nameOf(selection.previous.product)}>
                {nameOf(selection.previous.product)}
              </span>}
              {!isCategory && <div className="website-product-language-select">
                <Select ariaLabel="编辑语言" value={language} options={editorLanguages} disabled={busy}
                  onChange={(value) => setLanguage(contentLanguage.parse(value))} />
              </div>}
            </header>
            <fieldset className="website-product-editor" disabled={busy}>
              {!isCategory && <label>型号<input value={profile.code} onChange={(event) => patchProfile({ code: event.target.value })} /></label>}
              {(isCategory || !selection.previous) && settings}
              {isCategory ? <div className="website-product-fields">
                <label>中文名称<input value={draft.product.name_zh} onChange={(event) => patchProduct({ name_zh: event.target.value })} /></label>
                <label>英文名称<input value={draft.product.name_en} onChange={(event) => patchProduct({ name_en: event.target.value })} /></label>
              </div> : localizedText && <section className="website-product-language" aria-label="商品文案">
                <label>商品名称<input value={localizedText.name}
                  onChange={(event) => patchText({ name: event.target.value })} /></label>
                <label>材料<textarea rows={2} value={specs[materialIndex]?.value ?? ""} onChange={(event) => {
                  const value = event.target.value;
                  const next = materialIndex < 0 ? [...specs, { label: materialLabels[language], value }]
                    : specs.map((spec, index) => index === materialIndex ? { ...spec, value } : spec);
                  patchText({ specs: next });
                }} /></label>
                <label>关键特性<textarea rows={3} value={localizedText.highlights.join("\n")}
                  placeholder="每行一条" onChange={(event) => patchText({ highlights: event.target.value.split("\n") })} /></label>
                <details className="website-product-more">
                <summary>详细介绍与规格</summary>
                <div className="website-product-more-fields">
                <label>副标题<input value={localizedText.subtitle}
                  onChange={(event) => patchText({ subtitle: event.target.value })} /></label>
                <label>详细介绍标题<input value={localizedText.featureTitle}
                  onChange={(event) => patchText({ featureTitle: event.target.value })} /></label>
                <label>详细介绍<textarea rows={4} value={localizedText.featureBody}
                  onChange={(event) => patchText({ featureBody: event.target.value })} /></label>
                <section className="website-product-section">
                  <div className="website-admin-row"><strong>规格</strong><button className="button" type="button"
                    onClick={() => patchText({ specs: [...specs, { label: "", value: "" }] })}>
                    <Plus size={14} /> 添加规格</button></div>
                  {specs.map((spec, index) => <div className="website-product-field-row" key={index}>
                    {(["label", "value"] as const).map((key) => <input key={key} aria-label={key === "label" ? "规格名称" : "规格值"}
                      placeholder={key === "label" ? "规格名称" : "规格值"} value={spec[key]} onChange={(event) =>
                        patchText({ specs: specs.map((item, i) =>
                          i === index ? { ...item, [key]: event.target.value } : item) })} />)}
                    <button className="icon-button" type="button" aria-label="移除规格" onClick={() =>
                      patchText({ specs: specs.filter((_, i) => i !== index) })}><Trash2 size={14} /></button>
                  </div>)}
                </section>
                </div>
                </details>
              </section>}
              {!isCategory &&
                <section className="website-product-section" aria-label="商品图片">
                  <div className="website-admin-row"><strong>商品图片</strong><small>第一张为主图，可标记多张场景图</small></div>
                  <label className="button website-product-upload" onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault();
                      if (!busy) void uploadImage(event.dataTransfer.files[0]);
                    }}>
                    <ImagePlus size={16} /> 拖放图片或点击上传
                    <input type="file" aria-label="上传到图库" accept={imageTypes.join(",")} onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      void uploadImage(file);
                    }} />
                  </label>
                  <div className="website-product-gallery">
                    {gallery.images.map((value, index) => {
                      const image = websiteNewsImageUrl(value);
                      const label = index === 0 ? "主图" : `详情图 ${index + 1}`;
                      const scene = gallery.scenes.includes(value);
                      return <figure className="website-product-image-card" key={value}>
                        <label className="website-product-image-preview" title="点击或拖放图片替换"
                          onDragOver={(event) => event.preventDefault()}
                          onDrop={(event) => {
                            event.preventDefault();
                            if (!busy) void uploadImage(event.dataTransfer.files[0], index);
                          }}>
                          {image ? <img src={image} alt="" loading="lazy" /> : <Package size={20} />}
                          <input type="file" aria-label={`替换${label}`} accept={imageTypes.join(",")} onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = "";
                            void uploadImage(file, index);
                          }} />
                        </label>
                        <figcaption>{label}{scene && <span>场景图</span>}</figcaption>
                        <div className="website-product-image-actions">
                          <button type="button" className="button" disabled={index === 0} onClick={() => moveImage(index, -1)}>上移</button>
                          <button type="button" className="button" disabled={index === gallery.images.length - 1} onClick={() => moveImage(index, 1)}>下移</button>
                          <button type="button" className="button" aria-pressed={scene} onClick={() => updateGallery(gallery.images,
                            scene ? gallery.scenes.filter((item) => item !== value) : [...gallery.scenes, value])}>
                            {scene ? "取消场景" : "设为场景"}
                          </button>
                          <button type="button" className="button danger" aria-label={`移除${label}`}
                            onClick={() => updateGallery(gallery.images.filter((item) => item !== value))}>删除</button>
                        </div>
                      </figure>;
                    })}
                  </div>
                </section>
              }
            </fieldset>
            <footer className="website-admin-toolbar website-product-footer">
              <small role="status">{translationProgress || feedback.status || (dirty ? "有未保存的修改" : "")}</small>
              {dirty && <button className="button" type="button" disabled={busy} onClick={() => {
                if (!window.confirm("放弃当前记录的未保存修改？")) return;
                const baseline = catalogEntryFor(catalog!, selection.previous?.product.slug ?? "");
                setSelection(baseline ? { previous: baseline, entry: baseline } : undefined);
                setFeedback({});
              }}>放弃修改</button>}
              {selection.previous && <button className="button" type="button" disabled={busy} onClick={() => {
                if (selection.previous && window.confirm(`确定从网站删除「${nameOf(draft.product)}」？`))
                  void request({ type: "product-delete", previous: selection.previous });
              }}><Trash2 size={14} /> 删除</button>}
              {!isCategory && selection.previous && <button className="button" type="button" disabled={busy}
                onClick={() => patchProduct({ is_listed: Number(!draft.product.is_listed) })}>
                {draft.product.is_listed ? "下架商品" : "上架商品"}
              </button>}
              {!isCategory && <button className="button" type="button" disabled={busy || !draft.product.name_zh.trim()}
                onClick={() => setTranslationConfirm(true)}><Sparkles size={14} /> 一键生成其他语言</button>}
              <button className="button primary" disabled={busy || !dirty}><Save size={15} /> 保存到网站</button>
            </footer>
          </form>
        )}
      </div>
      {translationConfirm && <Dialog title="从中文主稿生成商品译文" close={() => setTranslationConfirm(false)}>
        <p>生成成功的语言将替换对应译文。{selection?.previous ? "完成后会将当前商品编辑内容同步到网站。" : "创建商品时同步译文。"}</p>
        <div className="dialog-footer">
          <button className="button" type="button" onClick={() => setTranslationConfirm(false)}>取消</button>
          <button className="button primary" type="button" disabled={busy} onClick={() => void generateTranslations()}>确认生成</button>
        </div>
      </Dialog>}
    </>
  );
}
