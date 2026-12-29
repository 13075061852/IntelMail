import {
  AlertCircle,
  ImageOff,
  Package,
  RefreshCw,
  Search,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../bridge";
import { Select } from "../../components/Select";
import {
  catalogCategoryName,
  catalogCategoryOptions,
  catalogProductKey,
  catalogProductMatches,
  catalogProductName,
} from "../../../shared/website/product-catalog";
import "./product-catalog.css";

type Catalog = Awaited<ReturnType<typeof api.getProductCatalog>>;

let lastCatalog: Catalog | undefined;
let catalogRequest: Promise<Catalog> | undefined;

function fetchCatalog() {
  catalogRequest ??= api
    .getProductCatalog()
    .then((result) => {
      lastCatalog = result;
      return result;
    })
    .finally(() => {
      catalogRequest = undefined;
    });
  return catalogRequest;
}

function ProductImage({
  src,
  name,
  revision,
  eager,
}: {
  src?: string;
  name: string;
  revision: string;
  eager: boolean;
}) {
  const [failedRevision, setFailedRevision] = useState<string>();
  return (
    <div className="product-catalog-image">
      {src && failedRevision !== revision ? (
        <img
          src={src}
          alt={name}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          onError={() => setFailedRevision(revision)}
        />
      ) : (
        <div className="product-image-empty">
          <ImageOff size={22} aria-hidden="true" />
          <span>{src ? "图片加载失败" : "暂无图片"}</span>
        </div>
      )}
    </div>
  );
}

function ProductSkeletons() {
  return (
    <div className="product-card-grid product-skeletons" aria-hidden="true">
      {Array.from({ length: 10 }, (_, index) => (
        <div className="product-catalog-card" key={index}>
          <div className="product-catalog-image" />
          <div className="product-card-copy">
            <span className="product-skeleton-category" />
            <span className="product-skeleton-name" />
            <span className="product-skeleton-name short" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ProductCatalogPage() {
  const [catalog, setCatalog] = useState(() => lastCatalog);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await fetchCatalog();
      setCatalog(result);
      setCategory((current) =>
        result.items.some((item) => item.category === current) ? current : "",
      );
    } catch (reason) {
      const message = (
        reason instanceof Error ? reason.message : String(reason)
      ).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
      setError(
        /fetch failed|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|aborted/i.test(message)
          ? "无法连接产品目录服务，请检查网络或代理设置后重试。"
          : message || "无法读取产品目录。",
      );
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    let active = true;
    void api
      .getCachedProductCatalog()
      .then((cached) => {
        if (active && cached) {
          lastCatalog = cached;
          setCatalog(cached);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) void load();
      });
    return () => {
      active = false;
    };
  }, [load]);

  const products = catalog?.items ?? [];
  const categories = catalogCategoryOptions(products);
  const keyword = query.trim().toLowerCase();
  const items = products.filter(
    (item) =>
      (!category || item.category === category) &&
      catalogProductMatches(item, keyword),
  );
  const filtering = Boolean(category || keyword);
  const resultsText = catalog
    ? filtering
      ? `${items.length} / ${products.length} 款产品`
      : `${products.length} 款产品`
    : loading
      ? "正在读取产品目录…"
      : "";

  return (
    <div className="product-page">
      <header className="page-heading product-page-heading">
        <h1>产品目录</h1>
        <button
          type="button"
          className="button product-refresh"
          disabled={loading}
          onClick={() => void load()}
        >
          <RefreshCw
            size={15}
            className={loading ? "spin" : ""}
            aria-hidden="true"
          />
          {loading ? "正在同步" : "刷新目录"}
        </button>
      </header>
      <section
        className="content-workspace product-workspace"
        aria-label="产品目录结果"
      >
        <div className="list-toolbar product-catalog-toolbar">
          <label className="product-search">
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              aria-label="搜索产品"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索产品名称或分类"
            />
          </label>
          <Select
            className="product-category-select"
            ariaLabel="筛选产品分类"
            value={category}
            disabled={!categories.length}
            onChange={setCategory}
            options={[{ value: "", label: "全部分类" }, ...categories]}
          />
          <span className="product-results-count" role="status">
            {resultsText}
          </span>
        </div>
        {catalog && error && (
          <div className="product-sync-error" role="alert">
            <AlertCircle size={16} aria-hidden="true" />
            <span>同步失败，仍显示上次的结果。{error}</span>
          </div>
        )}
        <div className="product-results-scroll" aria-busy={loading}>
          {loading && !catalog ? (
            <ProductSkeletons />
          ) : error && !catalog ? (
            <div className="product-state" role="alert">
              <AlertCircle size={26} aria-hidden="true" />
              <h2>无法同步产品目录</h2>
              <p>{error}</p>
              <button
                type="button"
                className="button"
                onClick={() => void load()}
              >
                重试
              </button>
            </div>
          ) : catalog && items.length ? (
            <div className="product-card-grid">
              {items.map((item, index) => (
                <article
                  className="product-catalog-card"
                  key={catalogProductKey(item)}
                >
                  <ProductImage
                    key={item.imageUrl}
                    src={item.imageUrl}
                    name={catalogProductName(item)}
                    revision={catalog.fetchedAt}
                    eager={index < 5}
                  />
                  <div className="product-card-copy">
                    <small title={catalogCategoryName(item)}>
                      {catalogCategoryName(item)}
                    </small>
                    <h2 title={catalogProductName(item)}>
                      {catalogProductName(item)}
                    </h2>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="product-state">
              {filtering ? (
                <Search size={26} aria-hidden="true" />
              ) : (
                <Package size={26} aria-hidden="true" />
              )}
              <h2>{filtering ? "没有匹配的产品" : "目录暂无产品"}</h2>
              {filtering && (
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    setQuery("");
                    setCategory("");
                  }}
                >
                  清除筛选
                </button>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
