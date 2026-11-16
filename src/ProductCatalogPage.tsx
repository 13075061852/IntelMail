import { ImageOff, Loader2, RefreshCw, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "./bridge";
import { Select } from "./Select";

type Catalog = Awaited<ReturnType<typeof api.getProductCatalog>>;

function ProductImage({ src, name }: { src?: string; name: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return (
    <div className="product-catalog-image">
      {src && !failed ? (
        <img src={src} alt={name} loading="lazy" onError={() => setFailed(true)} />
      ) : (
        <div className="product-image-empty"><ImageOff size={22} aria-hidden="true" /><span>{src ? "图片加载失败" : "暂无图片"}</span></div>
      )}
    </div>
  );
}

export function ProductCatalogPage() {
  const [catalog, setCatalog] = useState<Catalog>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const load = async () => {
    setLoading(true);
    setError("");
    try {
      setCatalog(await api.getProductCatalog());
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(
        /fetch failed|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|aborted/i.test(message)
          ? "无法连接产品目录服务。请检查网络或代理设置后重试，也可以先使用“公司资料”里保存的产品。"
          : message,
      );
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => void load(), []);
  const items = useMemo(
    () =>
      (catalog?.items ?? []).filter((item) =>
        (!category || item.category === category) &&
        `${item.name} ${item.category}`.toLowerCase().includes(query.trim().toLowerCase()),
      ),
    [catalog, query, category],
  );
  return (
    <div className="product-page">
      <header className="product-page-heading">
        <div>
          <h1>产品目录</h1>
        </div>
        <button type="button" className="product-refresh" disabled={loading} onClick={() => void load()}>
          <RefreshCw size={15} className={loading ? "spin" : ""} aria-hidden="true" />
          {loading ? "正在同步" : "刷新目录"}
        </button>
      </header>
      <div className="product-catalog-toolbar">
        <div className="product-search">
          <Search size={16} aria-hidden="true" />
          <input
            aria-label="搜索产品"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索产品名称或分类"
          />
        </div>
        <Select
          className="product-category-select"
          ariaLabel="筛选产品分类"
          value={category}
          onChange={setCategory}
          options={[
            { value: "", label: "全部分类" },
            ...[...new Set(catalog?.items.map((item) => item.category) ?? [])]
              .map((name) => ({ value: name, label: name })),
          ]}
        />
        {catalog && <span>显示 {items.length} / {catalog.items.length} 款产品</span>}
      </div>
      <div className="product-results-scroll">
      {error && <div className="warning" role="alert">同步失败：{error}{catalog ? "。当前显示上次的结果。" : ""}</div>}
      {loading && !catalog ? (
        <div className="loading"><Loader2 className="spin" /> 正在读取产品目录</div>
      ) : (
        <div className="product-card-grid">
          {items.map((item) => (
            <article className="product-catalog-card" key={item.name}>
              <ProductImage src={item.imageUrl} name={item.name} />
              <div>
                <small>{item.category}</small>
                <h2>{item.name}</h2>
              </div>
            </article>
          ))}
          {!loading && !items.length && <p className="muted">{error && !catalog ? "无法读取产品，请检查网络后刷新。" : "没有匹配的产品。"}</p>}
        </div>
      )}
      </div>
    </div>
  );
}
