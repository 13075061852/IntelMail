import { useWebsiteDraft } from "../../app/UnsavedChanges";
import {
  ImagePlus,
  Loader2,
  Package,
  Pencil,
  Plus,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { contentLanguageOptions } from "../../../shared/content-languages";
import type { ModelSelection } from "../../../shared/auth";
import {
  catalogEntryFor,
  type CatalogEntry,
  type ProductProfile,
  type WebsiteAdminAction,
  type WebsiteAdminResult,
  type WebsiteCatalog,
} from "../../../shared/website/admin";
import { websiteNewsImageUrl } from "../../../shared/website/news";
import {
  readWebsiteProductGallery,
  serializeWebsiteProductGallery,
} from "../../../shared/website/product-gallery";
import {
  productExtraLanguage,
  productMaterialIndex,
  productTranslationTargets,
  websiteProductLanguage,
  websiteProductText,
  withWebsiteProductText,
  type ProductLanguageText,
  type WebsiteProductLanguage,
} from "../../../shared/website/product-languages";
import { api } from "../../bridge";
import { Select } from "../../components/Select";
import { websiteAdminError } from "./WebsiteAdminError";
import "./website-admin.css";
import "./website-products.css";

const nameOf = (row: CatalogEntry["product"]) =>
  row.name_en || row.name_zh || row.slug;
const emptyProfile = (slug: string): ProductProfile => ({
  slug,
  code: "",
  subtitle_zh: "",
  subtitle_en: "",
  highlights_zh: "[]",
  highlights_en: "[]",
  feature_title_zh: "",
  feature_title_en: "",
  feature_body_zh: "",
  feature_body_en: "",
  specs_zh: "[]",
  specs_en: "[]",
  gallery_json: "{}",
});

const imageTypes = ["image/jpeg", "image/png", "image/webp"] as const;
type ImageType = (typeof imageTypes)[number];
type ProductRow = CatalogEntry["product"];
type ProductSelection = {
  previous: CatalogEntry | null;
  entry: CatalogEntry;
  newCategoryLevel?: "top" | "second";
};
type ProductFeedback = { error?: string; status?: string };
function isSameProduct(
  current: ProductSelection | undefined,
  target: ProductSelection,
) {
  return (
    current === target ||
    (!!target.previous &&
      current?.previous?.product.slug === target.previous.product.slug)
  );
}
const editorLanguages = contentLanguageOptions.flatMap((option) =>
  option.value === "zh"
    ? []
    : [option.value === "en" ? { ...option, label: "英语（主稿）" } : option],
);
const materialLabels = {
  en: "Material",
  fr: "Matériau",
  es: "Material",
  de: "Material",
  pt: "Material",
  it: "Materiale",
  ja: "素材",
  ko: "소재",
} satisfies Record<WebsiteProductLanguage, string>;

function CategoryColumn({
  title,
  rows,
  selected,
  count,
  busy,
  onSelect,
  onCompactSelect,
  onAdd,
  onEdit,
  onDelete,
  children,
}: {
  title: string;
  rows: ProductRow[];
  selected: string;
  count: (slug: string) => number;
  busy: boolean;
  onSelect: (slug: string) => void;
  onCompactSelect?: (slug: string) => void;
  onAdd: () => void;
  onEdit: () => void;
  onDelete: () => void;
  children?: ReactNode;
}) {
  return (
    <section className="website-product-category" aria-label={title}>
      <header className="website-admin-toolbar">
        <strong>{title}</strong>
        <div className="website-product-compact-filters">
          <Select
            ariaLabel={title}
            value={selected}
            onChange={onCompactSelect ?? onSelect}
            disabled={busy}
            options={[
              { value: "", label: `全部${title}` },
              ...rows.map((row) => ({ value: row.slug, label: nameOf(row) })),
            ]}
          />
        </div>
        <div className="website-product-actions">
          <button
            type="button"
            className="icon-button"
            disabled={busy || !selected}
            title={`编辑${title}`}
            aria-label={`编辑${title}`}
            onClick={onEdit}
          >
            <Pencil size={14} />
          </button>
          <button
            type="button"
            className="icon-button"
            disabled={busy}
            title={`新建${title}`}
            aria-label={`新建${title}`}
            onClick={onAdd}
          >
            <Plus size={16} />
          </button>
          <button
            type="button"
            className="icon-button"
            disabled={busy || !selected}
            title={`删除${title}`}
            aria-label={`删除${title}`}
            onClick={onDelete}
          >
            <Trash2 size={14} />
          </button>
        </div>
      </header>
      <div className="website-admin-list">
        {rows.map((row) => (
          <button
            key={row.slug}
            type="button"
            className="website-product-category-row"
            aria-pressed={selected === row.slug}
            disabled={busy}
            onClick={() => onSelect(row.slug)}
          >
            <span>
              <strong>{nameOf(row)}</strong>
            </span>
            <span className="website-product-count">{count(row.slug)}</span>
          </button>
        ))}
        {!rows.length && <p className="website-admin-empty">暂无分类</p>}
      </div>
      {children}
    </section>
  );
}

export function WebsiteProductsPanel({
  refresh,
  disconnected,
  defaultModel,
  session,
}: {
  refresh: number;
  disconnected: () => void;
  defaultModel: ModelSelection;
  session: AbortSignal;
}) {
  const [catalog, setCatalog] = useState<WebsiteCatalog>();
  const [selection, setSelection] = useState<ProductSelection>();
  const [query, setQuery] = useState("");
  const [topChoice, setTopChoice] = useState<string>();
  const [secondChoice, setSecondChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<ProductFeedback>({});
  const [language, setLanguage] = useState<WebsiteProductLanguage>("en");
  const [translation, setTranslation] = useState<{
    target: ProductSelection;
    message: string;
  }>();
  const [translationFeedback, setTranslationFeedback] = useState<{
    target: ProductSelection;
    feedback: ProductFeedback;
  }>();
  const inFlight = useRef(false);
  const translationJob = useRef<ProductSelection | undefined>(undefined);
  const stagedTranslations = useRef(new Map<string, ProductSelection>());
  const catalogQueue = useRef(Promise.resolve());
  const dirty =
    !!selection &&
    JSON.stringify(selection.entry) !== JSON.stringify(selection.previous);
  const translationProgress =
    translation && isSameProduct(selection, translation.target)
      ? translation.message
      : undefined;
  const editorLocked = busy || !!translationProgress;
  useWebsiteDraft("网站商品", dirty || !!translationProgress);
  const allowSwitch =
    !dirty || (!!selection?.previous && !!translationProgress);
  const selectedFeedback =
    translationFeedback && isSameProduct(selection, translationFeedback.target)
      ? translationFeedback.feedback
      : undefined;
  const draft = selection?.entry;
  const profile = draft?.profile ?? emptyProfile(draft?.product.slug ?? "");
  const gallery = readWebsiteProductGallery(profile.gallery_json);

  function clearEditorFeedback() {
    setFeedback({});
    if (selectedFeedback) setTranslationFeedback(undefined);
  }

  function catalogRequest(action: WebsiteAdminAction) {
    const result = catalogQueue.current.then(() => {
      if (session.aborted) return { connected: false } as const;
      return api.websiteInquiries(action);
    });
    catalogQueue.current = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function applyCatalog(
    result: Extract<WebsiteAdminResult, { catalog: WebsiteCatalog }>,
  ) {
    setCatalog(result.catalog);
    const renamed = new Map(Object.entries(result.slugRenames ?? {}));
    const resolve = (slug: string) => renamed.get(slug) ?? slug;
    if (renamed.size) {
      setTopChoice((current) => current && resolve(current));
      setSecondChoice(resolve);
    }
    return resolve;
  }

  async function request(
    action: WebsiteAdminAction,
    replaceAt?: number,
    savedStatus = "已保存到网站",
  ) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFeedback({});
    try {
      const result = await catalogRequest(action);
      if (session.aborted) return;
      if (!result.connected) {
        disconnected();
        return;
      }
      if ("catalog" in result) {
        const resolve = applyCatalog(result);
        if (action.type === "product-save") {
          stagedTranslations.current.delete(action.entry.product.slug);
          setTranslationFeedback(undefined);
          const saved = catalogEntryFor(
            result.catalog,
            resolve(action.entry.product.slug),
          );
          if (!saved) throw new Error("网站已保存，请刷新目录核对商品地址。");
          setSelection({ previous: saved, entry: saved });
          if (
            isCategory &&
            action.previous?.product.parent_slug !== saved.product.parent_slug
          ) {
            const parent = saved.product.parent_slug;
            if (!parent) chooseTop(saved.product.slug);
            else {
              chooseTop(parent);
              setSecondChoice(saved.product.slug);
            }
          }
          setFeedback({ status: savedStatus });
        } else if (action.type === "product-delete") {
          stagedTranslations.current.delete(action.previous.product.slug);
          setTranslationFeedback(undefined);
          setSelection(undefined);
          setFeedback({ status: "已从网站删除" });
        } else if (!dirty && draft) {
          const latest = catalogEntryFor(result.catalog, draft.product.slug);
          setSelection(
            latest ? { previous: latest, entry: latest } : undefined,
          );
        }
      } else if ("productImage" in result) {
        const replaced =
          replaceAt === undefined ? undefined : gallery.images[replaceAt];
        const images =
          replaced === undefined
            ? [...gallery.images, result.productImage]
            : gallery.images.map((image, index) =>
                index === replaceAt ? result.productImage : image,
              );
        updateGallery(
          images,
          gallery.scenes.map((image) =>
            image === replaced ? result.productImage : image,
          ),
        );
        setFeedback({ status: "图片已上传，保存商品后更新到网站" });
      }
    } catch (cause) {
      setFeedback({ error: websiteAdminError(cause) });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const load = useEffectEvent(() => {
    void request({ type: "product-catalog" });
  });
  useEffect(() => {
    load();
  }, [refresh]);

  function patchProduct(patch: Partial<CatalogEntry["product"]>) {
    setSelection(
      (current) =>
        current && {
          ...current,
          entry: {
            ...current.entry,
            product: { ...current.entry.product, ...patch },
          },
        },
    );
    clearEditorFeedback();
  }

  function patchProfile(patch: Partial<ProductProfile>) {
    setSelection((current) => {
      if (!current) return current;
      return {
        ...current,
        entry: {
          ...current.entry,
          profile: { ...profile, ...patch, slug: current.entry.product.slug },
        },
      };
    });
    clearEditorFeedback();
  }

  function openProduct(slug: string) {
    if (
      !catalog ||
      busy ||
      selection?.previous?.product.slug === slug ||
      (!allowSwitch && !window.confirm("放弃当前记录的未保存修改？"))
    )
      return;
    const next = catalogEntryFor(catalog, slug);
    if (!next) return;
    const pending = translationJob.current;
    setSelection(
      pending?.previous?.product.slug === slug
        ? pending
        : (stagedTranslations.current.get(slug) ?? {
            previous: next,
            entry: next,
          }),
    );
    setLanguage("en");
    setFeedback({});
  }

  function addProduct(asCategory: boolean, parent: string | null) {
    if (
      !catalog ||
      busy ||
      (!allowSwitch && !window.confirm("放弃当前记录的未保存修改？"))
    )
      return;
    setSelection({
      previous: null,
      newCategoryLevel: asCategory ? (parent ? "second" : "top") : undefined,
      entry: {
        product: {
          slug: "",
          parent_slug: parent,
          sort_order:
            Math.max(
              0,
              ...catalog.products
                .filter((row) => row.parent_slug === parent)
                .map((row) => row.sort_order),
            ) + 1,
          name_zh: "",
          name_en: "",
          is_listed: 1,
        },
        profile: asCategory ? undefined : emptyProfile(""),
      },
    });
    setLanguage("en");
    setFeedback({});
  }

  function patchText(patch: Partial<ProductLanguageText>) {
    setSelection(
      (current) =>
        current && {
          ...current,
          entry: withWebsiteProductText(
            current.entry,
            current.entry.profile ?? profile,
            language,
            patch,
          ),
        },
    );
    clearEditorFeedback();
  }

  async function generateTranslations() {
    if (!selection || !draft || inFlight.current || translationJob.current)
      return;
    const name = draft.product.name_en.trim();
    if (!name) return;
    const target = selection;
    translationJob.current = target;
    setTranslation({ target, message: "正在生成…" });
    setTranslationFeedback(undefined);
    setFeedback({});
    let updated = draft;
    const finish = (
      entry: CatalogEntry,
      feedback: ProductFeedback,
      saved?: CatalogEntry,
    ) => {
      const next = saved
        ? { previous: saved, entry: saved }
        : { ...target, entry };
      if (target.previous) {
        const slug = target.previous.product.slug;
        if (saved || entry === target.previous)
          stagedTranslations.current.delete(slug);
        else stagedTranslations.current.set(slug, next);
      }
      setSelection((current) =>
        isSameProduct(current, target) ? next : current,
      );
      setTranslationFeedback({ target: next, feedback });
    };
    try {
      if (isCategory) {
        // Only legacy categories already backed by a profile have a place
        // to store manual translations. Modern category names use the site's job.
        if (!target.previous?.profile || !draft.profile) return;
        const names = await api.translateWebsiteCategory({
          name,
          modelSelection: defaultModel,
        });
        if (session.aborted) return;
        for (const target of productExtraLanguage.options)
          updated = withWebsiteProductText(updated, updated.profile!, target, {
            name: names[target],
          });
        finish(updated, {
          status: `已生成 ${productTranslationTargets.length} 种译文，保存后同步`,
        });
        return;
      }
      const translations = await api.translateWebsiteProduct({
        source: websiteProductText(draft, "en"),
        modelSelection: defaultModel,
      });
      if (session.aborted) return;
      for (const language of productTranslationTargets)
        updated = withWebsiteProductText(
          updated,
          updated.profile ?? profile,
          language,
          translations[language],
        );
      if (!target.previous) {
        finish(updated, {
          status: `已填入 ${productTranslationTargets.length} 种译文，新建商品后同步`,
        });
        return;
      }
      setTranslation({ target, message: "正在同步…" });
      const result = await catalogRequest({
        type: "product-save",
        previous: target.previous,
        entry: updated,
      });
      if (session.aborted) return;
      if (!result.connected) {
        finish(updated, {
          error: "网站登录过期，译文已保留，请重新登录后保存。",
        });
        disconnected();
        return;
      }
      if (!("catalog" in result))
        throw new Error("网站未确认保存，可以手动重试保存。");
      const resolve = applyCatalog(result);
      const saved = catalogEntryFor(
        result.catalog,
        resolve(updated.product.slug),
      );
      if (!saved) throw new Error("保存后未找到商品，可以手动重试保存。");
      finish(
        saved,
        { status: `已同步 ${productTranslationTargets.length} 种译文` },
        saved,
      );
    } catch (cause) {
      if (!session.aborted)
        finish(updated, { error: websiteAdminError(cause) });
    } finally {
      translationJob.current = undefined;
      setTranslation(undefined);
    }
  }

  const rows = [...(catalog?.products ?? [])].sort(
    (a, b) => a.sort_order - b.sort_order,
  );
  const rowsBySlug = new Map(rows.map((row) => [row.slug, row]));
  const parents = new Set(rows.map((row) => row.parent_slug));
  const profiles = new Map(catalog?.profiles.map((row) => [row.slug, row]));
  const categories = rows.filter((row) => {
    if (parents.has(row.slug)) return true;
    const rowProfile = profiles.get(row.slug);
    if (rowProfile)
      return (
        readWebsiteProductGallery(rowProfile.gallery_json).fields.category ===
        true
      );
    return !row.parent_slug || !rowsBySlug.get(row.parent_slug)?.parent_slug;
  });
  const categorySlugs = new Set(categories.map((row) => row.slug));
  const topCategories = categories.filter((row) => !row.parent_slug);
  const top =
    topChoice === "" || topCategories.some((row) => row.slug === topChoice)
      ? (topChoice ?? "")
      : (topCategories[0]?.slug ?? "");
  const secondCategories = top
    ? categories.filter((row) => belongsTo(row.slug, top))
    : [];
  const second = secondCategories.some((row) => row.slug === secondChoice)
    ? secondChoice
    : "";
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
  const filtered = products.filter(
    (row) =>
      (!category || belongsTo(row.slug, category)) &&
      (!needle ||
        `${row.name_zh} ${row.name_en} ${row.slug} ${profiles.get(row.slug)?.code ?? ""}`
          .toLowerCase()
          .includes(needle)),
  );
  const isCategory =
    !!draft &&
    (selection?.previous
      ? categories.some((row) => row.slug === draft.product.slug)
      : !!selection?.newCategoryLevel);
  const categoryLevel =
    isCategory &&
    (selection?.previous
      ? selection.previous.product.parent_slug
        ? "second"
        : "top"
      : selection?.newCategoryLevel);
  const localizedText = draft && websiteProductText(draft, language);
  const specs = localizedText?.specs ?? [];
  const materialIndex = productMaterialIndex(
    specs,
    draft && language !== "en"
      ? websiteProductText(draft, "en").specs
      : undefined,
  );
  function updateGallery(images: string[], scenes = gallery.scenes) {
    patchProfile({
      gallery_json: serializeWebsiteProductGallery(
        gallery.fields,
        images,
        scenes,
      ),
    });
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
    const mime = imageTypes.find(
      (format): format is ImageType => format === file.type,
    );
    if (!mime || file.size < 1 || file.size > 20 * 1024 * 1024) {
      setFeedback({ error: "请选择不超过 20 MB 的 JPG、PNG 或 WebP 图片。" });
      return;
    }
    inFlight.current = true;
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      inFlight.current = false;
      await request(
        { type: "product-image", name: file.name.slice(-200), mime, bytes },
        replaceAt,
      );
    } catch (cause) {
      inFlight.current = false;
      setBusy(false);
      setFeedback({ error: websiteAdminError(cause) });
    }
  }
  const addTop = () => addProduct(true, null);
  const addSecond = () => addProduct(true, top);
  function deleteCategory(slug: string) {
    const entry = catalog && catalogEntryFor(catalog, slug);
    if (
      !entry ||
      busy ||
      translationJob.current?.previous?.product.slug === slug
    )
      return;
    const discard = dirty ? "当前未保存的修改也会放弃。" : "";
    if (
      window.confirm(
        `确定从网站删除「${nameOf(entry.product)}」及其品类介绍、常见问题和 SEO 设置？${discard}`,
      )
    )
      void request({ type: "product-delete", previous: entry });
  }
  const countProducts = (slug: string) =>
    products.filter((row) => belongsTo(row.slug, slug)).length;
  const creationFields = draft && !selection?.previous && (
    <div className="website-product-fields">
      <label>
        SEO 地址
        <input
          required
          maxLength={200}
          pattern="[a-z0-9]+(-[a-z0-9]+)*"
          value={draft.product.slug}
          onChange={(event) => patchProduct({ slug: event.target.value })}
        />
      </label>
      <label htmlFor="website-product-parent">
        上级分类
        <select
          id="website-product-parent"
          value={draft.product.parent_slug ?? ""}
          disabled={selection?.newCategoryLevel === "top"}
          required={selection?.newCategoryLevel === "second"}
          onChange={(event) =>
            patchProduct({ parent_slug: event.target.value || null })
          }
        >
          <option value="">无</option>
          {categories
            .filter(
              (row) =>
                (!isCategory || !row.parent_slug) &&
                row.slug !== draft.product.slug &&
                !belongsTo(row.slug, draft.product.slug),
            )
            .map((row) => (
              <option key={row.slug} value={row.slug}>
                {nameOf(row)}
              </option>
            ))}
        </select>
      </label>
      <label>
        排序
        <input
          type="number"
          step="1"
          value={draft.product.sort_order}
          onChange={(event) =>
            patchProduct({ sort_order: Number(event.target.value) })
          }
        />
      </label>
      <label className="website-product-listed">
        <input
          type="checkbox"
          checked={!!draft.product.is_listed}
          onChange={(event) =>
            patchProduct({ is_listed: Number(event.target.checked) })
          }
        />{" "}
        在网站展示
      </label>
    </div>
  );

  const automaticCategoryName = isCategory && !selection?.previous?.profile;
  const translationButton = draft && !automaticCategoryName && (
    <button
      className="button primary website-product-translate"
      type="button"
      disabled={busy || !!translation || !draft.product.name_en.trim()}
      aria-busy={!!translationProgress}
      aria-label={
        isCategory && !translationProgress ? "生成其他语言" : undefined
      }
      title={isCategory && !translationProgress ? "生成其他语言" : undefined}
      onClick={() => void generateTranslations()}
    >
      <span aria-hidden={!!translationProgress}>
        <Sparkles size={14} aria-hidden="true" />{" "}
        {isCategory ? "生成译名" : "一键生成其他语言"}
      </span>
      {translationProgress && (
        <span>
          <Loader2 size={14} className="spin" aria-hidden="true" />{" "}
          {translationProgress}
        </span>
      )}
    </button>
  );
  const notice = feedback.status || selectedFeedback?.status;
  const error = feedback.error || selectedFeedback?.error;
  const editor = draft && selection && (
    <form
      className={
        isCategory
          ? "website-admin-detail website-category-editor"
          : "website-admin-detail"
      }
      data-creating={!selection.previous}
      aria-label={
        isCategory
          ? `编辑${categoryLevel === "top" ? "一级分类" : "二级分类"}`
          : "网站商品编辑"
      }
      onSubmit={(event) => {
        event.preventDefault();
        if (!dirty || editorLocked) return;
        const product = { ...draft.product, slug: draft.product.slug.trim() };
        const entry = {
          product,
          profile: draft.profile && { ...draft.profile, slug: product.slug },
        };
        void request({
          type: "product-save",
          entry,
          previous: selection.previous,
        });
      }}
    >
      <header className="website-admin-toolbar">
        <strong>
          {isCategory
            ? selection.previous
              ? "修改名称"
              : "新建分类"
            : "商品详情"}
        </strong>
        {isCategory && (
          <button
            className="icon-button"
            type="button"
            disabled={busy}
            title="关闭分类编辑"
            aria-label="关闭分类编辑"
            onClick={() => {
              if (!allowSwitch && !window.confirm("放弃当前分类的未保存修改？"))
                return;
              setSelection(undefined);
              setFeedback({});
            }}
          >
            <X size={14} />
          </button>
        )}
        {!isCategory && selection.previous && (
          <span
            className="website-product-current"
            title={nameOf(selection.previous.product)}
          >
            {nameOf(selection.previous.product)}
          </span>
        )}
        {!isCategory && (
          <div className="website-product-language-select">
            <Select
              ariaLabel="编辑语言"
              value={language}
              options={editorLanguages}
              disabled={busy}
              onChange={(value) =>
                setLanguage(websiteProductLanguage.parse(value))
              }
            />
          </div>
        )}
      </header>
      <div className="website-product-editor-scroll">
        <fieldset className="website-product-editor" disabled={editorLocked}>
          {!isCategory && (
            <label>
              型号
              <input
                value={profile.code}
                onChange={(event) => patchProfile({ code: event.target.value })}
              />
            </label>
          )}
          {creationFields}
          {isCategory ? (
            <label>
              英文名称
              <input
                required
                value={draft.product.name_en}
                onChange={(event) =>
                  patchProduct({ name_en: event.target.value })
                }
              />
            </label>
          ) : (
            localizedText && (
              <section
                className="website-product-language"
                aria-label="商品文案"
              >
                <label>
                  商品名称
                  <input
                    value={localizedText.name}
                    onChange={(event) =>
                      patchText({ name: event.target.value })
                    }
                  />
                </label>
                <label>
                  材料
                  <textarea
                    rows={2}
                    value={specs[materialIndex]?.value ?? ""}
                    onChange={(event) => {
                      const value = event.target.value;
                      const next =
                        materialIndex < 0
                          ? [
                              ...specs,
                              { label: materialLabels[language], value },
                            ]
                          : specs.map((spec, index) =>
                              index === materialIndex
                                ? { ...spec, value }
                                : spec,
                            );
                      patchText({ specs: next });
                    }}
                  />
                </label>
                <label>
                  关键特性
                  <textarea
                    rows={3}
                    value={localizedText.highlights.join("\n")}
                    placeholder="每行一条"
                    onChange={(event) =>
                      patchText({ highlights: event.target.value.split("\n") })
                    }
                  />
                </label>
                <details className="website-product-more">
                  <summary>详细介绍与规格</summary>
                  <div className="website-product-more-fields">
                    <label>
                      副标题
                      <input
                        value={localizedText.subtitle}
                        onChange={(event) =>
                          patchText({ subtitle: event.target.value })
                        }
                      />
                    </label>
                    <label>
                      详细介绍标题
                      <input
                        value={localizedText.featureTitle}
                        onChange={(event) =>
                          patchText({ featureTitle: event.target.value })
                        }
                      />
                    </label>
                    <label>
                      详细介绍
                      <textarea
                        rows={4}
                        value={localizedText.featureBody}
                        onChange={(event) =>
                          patchText({ featureBody: event.target.value })
                        }
                      />
                    </label>
                    <section className="website-product-section">
                      <div className="website-admin-row">
                        <strong>规格</strong>
                        <button
                          className="button"
                          type="button"
                          onClick={() =>
                            patchText({
                              specs: [...specs, { label: "", value: "" }],
                            })
                          }
                        >
                          <Plus size={14} /> 添加规格
                        </button>
                      </div>
                      {specs.map((spec, index) => (
                        <div className="website-product-field-row" key={index}>
                          {(["label", "value"] as const).map((key) => (
                            <input
                              key={key}
                              aria-label={
                                key === "label" ? "规格名称" : "规格值"
                              }
                              placeholder={
                                key === "label" ? "规格名称" : "规格值"
                              }
                              value={spec[key]}
                              onChange={(event) =>
                                patchText({
                                  specs: specs.map((item, i) =>
                                    i === index
                                      ? { ...item, [key]: event.target.value }
                                      : item,
                                  ),
                                })
                              }
                            />
                          ))}
                          <button
                            className="icon-button"
                            type="button"
                            aria-label="移除规格"
                            onClick={() =>
                              patchText({
                                specs: specs.filter((_, i) => i !== index),
                              })
                            }
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      ))}
                    </section>
                  </div>
                </details>
              </section>
            )
          )}
          {!isCategory && (
            <section className="website-product-section" aria-label="商品图片">
              <div className="website-admin-row">
                <strong>商品图片</strong>
                <small>第一张为主图，可标记多张场景图</small>
              </div>
              <label
                className="button website-product-upload"
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  if (!editorLocked)
                    void uploadImage(event.dataTransfer.files[0]);
                }}
              >
                <ImagePlus size={16} /> 拖放图片或点击上传
                <input
                  type="file"
                  aria-label="上传到图库"
                  accept={imageTypes.join(",")}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    void uploadImage(file);
                  }}
                />
              </label>
              <div className="website-product-gallery">
                {gallery.images.map((value, index) => {
                  const image = websiteNewsImageUrl(value);
                  const label = index === 0 ? "主图" : `详情图 ${index + 1}`;
                  const scene = gallery.scenes.includes(value);
                  return (
                    <figure className="website-product-image-card" key={value}>
                      <label
                        className="website-product-image-preview"
                        title="点击或拖放图片替换"
                        onDragOver={(event) => event.preventDefault()}
                        onDrop={(event) => {
                          event.preventDefault();
                          if (!editorLocked)
                            void uploadImage(
                              event.dataTransfer.files[0],
                              index,
                            );
                        }}
                      >
                        {image ? (
                          <img src={image} alt="" loading="lazy" />
                        ) : (
                          <Package size={20} />
                        )}
                        <input
                          type="file"
                          aria-label={`替换${label}`}
                          accept={imageTypes.join(",")}
                          onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = "";
                            void uploadImage(file, index);
                          }}
                        />
                      </label>
                      <figcaption>
                        {label}
                        {scene && <span>场景图</span>}
                      </figcaption>
                      <div className="website-product-image-actions">
                        <button
                          type="button"
                          className="button"
                          disabled={index === 0}
                          onClick={() => moveImage(index, -1)}
                        >
                          上移
                        </button>
                        <button
                          type="button"
                          className="button"
                          disabled={index === gallery.images.length - 1}
                          onClick={() => moveImage(index, 1)}
                        >
                          下移
                        </button>
                        <button
                          type="button"
                          className="button"
                          aria-pressed={scene}
                          onClick={() =>
                            updateGallery(
                              gallery.images,
                              scene
                                ? gallery.scenes.filter(
                                    (item) => item !== value,
                                  )
                                : [...gallery.scenes, value],
                            )
                          }
                        >
                          {scene ? "取消场景" : "设为场景"}
                        </button>
                        <button
                          type="button"
                          className="button danger"
                          aria-label={`移除${label}`}
                          onClick={() =>
                            updateGallery(
                              gallery.images.filter((item) => item !== value),
                            )
                          }
                        >
                          删除
                        </button>
                      </div>
                    </figure>
                  );
                })}
              </div>
            </section>
          )}
        </fieldset>
      </div>
      {isCategory ? (
        <footer className="website-category-footer">
          <small
            role="status"
            title={
              automaticCategoryName
                ? "官网配置翻译模型后，定时任务会根据英文名称更新译名。"
                : undefined
            }
          >
            {notice || (automaticCategoryName && "译名由官网自动更新")}
          </small>
          <div className="website-category-editor-actions">
            {translationButton}
            <button
              className="button primary"
              type="submit"
              disabled={editorLocked || !dirty}
              aria-label="保存到网站"
              title="保存到网站"
            >
              保存
            </button>
          </div>
        </footer>
      ) : (
        <footer className="website-admin-toolbar website-product-footer">
          <small role="status">
            {notice || (dirty && !translationProgress ? "有未保存的修改" : "")}
          </small>
          {dirty && (
            <button
              className="button"
              type="button"
              disabled={editorLocked}
              onClick={() => {
                if (!window.confirm("放弃当前记录的未保存修改？")) return;
                const baseline = catalogEntryFor(
                  catalog!,
                  selection.previous?.product.slug ?? "",
                );
                if (baseline)
                  stagedTranslations.current.delete(baseline.product.slug);
                setTranslationFeedback(undefined);
                setSelection(
                  baseline
                    ? { previous: baseline, entry: baseline }
                    : undefined,
                );
                setFeedback({});
              }}
            >
              放弃修改
            </button>
          )}
          {selection.previous && (
            <button
              className="button"
              type="button"
              disabled={editorLocked}
              onClick={() => {
                if (
                  selection.previous &&
                  window.confirm(`确定从网站删除「${nameOf(draft.product)}」？`)
                )
                  void request({
                    type: "product-delete",
                    previous: selection.previous,
                  });
              }}
            >
              <Trash2 size={14} /> 删除
            </button>
          )}
          {selection.previous && (
            <button
              className="button"
              type="button"
              disabled={editorLocked}
              onClick={() =>
                patchProduct({ is_listed: Number(!draft.product.is_listed) })
              }
            >
              {draft.product.is_listed ? "下架商品" : "上架商品"}
            </button>
          )}
          {translationButton}
          <button className="button primary" disabled={editorLocked || !dirty}>
            <Save size={15} /> 保存到网站
          </button>
        </footer>
      )}
    </form>
  );

  return (
    <>
      {error && (
        <p className="website-inquiries-error" role="alert">
          {error}
        </p>
      )}
      <div className="website-admin-grid website-products-workbench">
        <CategoryColumn
          title="一级分类"
          rows={topCategories}
          selected={top}
          count={(slug) =>
            categories.filter((row) => row.parent_slug === slug).length
          }
          busy={busy || !catalog}
          onSelect={(slug) => chooseTop(top === slug ? "" : slug)}
          onCompactSelect={chooseTop}
          onAdd={addTop}
          onEdit={() => openProduct(top)}
          onDelete={() => deleteCategory(top)}
        >
          {categoryLevel === "top" && editor}
        </CategoryColumn>
        <CategoryColumn
          title="二级分类"
          rows={secondCategories}
          selected={second}
          count={countProducts}
          busy={busy || !top}
          onSelect={(slug) => setSecondChoice(second === slug ? "" : slug)}
          onCompactSelect={setSecondChoice}
          onAdd={addSecond}
          onEdit={() => openProduct(second)}
          onDelete={() => deleteCategory(second)}
        >
          {categoryLevel === "second" && editor}
        </CategoryColumn>
        <aside
          className="website-admin-rail website-products-rail"
          aria-label="网站商品列表"
        >
          <header className="website-admin-toolbar">
            <strong>商品列表</strong>
            <button
              className="button"
              type="button"
              disabled={busy || !catalog}
              onClick={() =>
                addProduct(
                  false,
                  category ||
                    categories.find((row) => row.parent_slug)?.slug ||
                    null,
                )
              }
            >
              <Plus size={14} /> 新建
            </button>
          </header>
          <div className="website-product-search">
            <label className="website-inquiries-search">
              <Search size={15} aria-hidden="true" />
              <input
                type="search"
                aria-label="搜索商品"
                placeholder="搜索名称、型号或 SEO 地址"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          </div>
          <div className="website-admin-list">
            {filtered.map((row) => {
              const gallery = readWebsiteProductGallery(
                profiles.get(row.slug)?.gallery_json ?? "",
              );
              const image = websiteNewsImageUrl(gallery.images[0] ?? "");
              return (
                <button
                  className="website-admin-item website-product-item"
                  type="button"
                  key={row.slug}
                  disabled={busy}
                  aria-current={selection?.previous?.product.slug === row.slug}
                  onClick={() => openProduct(row.slug)}
                >
                  {image ? (
                    <img src={image} loading="lazy" alt="" />
                  ) : (
                    <span className="website-product-icon">
                      <Package size={18} />
                    </span>
                  )}
                  <span>
                    <strong>{nameOf(row)}</strong>
                    <small>{profiles.get(row.slug)?.code || row.slug}</small>
                  </span>
                  {!row.is_listed && (
                    <span className="website-admin-badge">下架</span>
                  )}
                </button>
              );
            })}
            {!filtered.length && (
              <p className="website-admin-empty">
                {catalog
                  ? "暂无匹配的商品"
                  : error
                    ? "目录未加载，请刷新重试"
                    : "正在读取网站商品…"}
              </p>
            )}
          </div>
          <footer className="website-product-total">
            {filtered.length} 个商品
          </footer>
        </aside>
        {!isCategory && editor ? (
          editor
        ) : (
          <div className="website-admin-empty">
            <Package size={23} />
            选择要编辑的商品
          </div>
        )}
      </div>
    </>
  );
}
