export type CatalogProduct = {
  name: string;
  category: string;
  slug?: string;
  nameZh?: string;
  categoryZh?: string;
  detailsZh?: string;
  imageUrl?: string;
  galleryUrls?: string[];
  details?: string;
};

export type ProductCatalog = {
  sourceUrl: string;
  fetchedAt: string;
  categories: string[];
  products: string[];
  items: CatalogProduct[];
};

export function catalogProductName(product: CatalogProduct) {
  return product.nameZh || product.name;
}

export function catalogProductKey(product: CatalogProduct) {
  return product.slug ? `slug:${product.slug}` : `name:${product.name}`;
}

export function catalogCategoryName(product: CatalogProduct) {
  return product.categoryZh || product.category;
}

export function catalogCategoryOptions(products: CatalogProduct[]) {
  const labels = new Map<string, string>();
  for (const product of products) {
    if (product.categoryZh || !labels.has(product.category))
      labels.set(product.category, catalogCategoryName(product));
  }
  return [...labels].map(([value, label]) => ({ value, label }));
}

export function catalogProductMatches(
  product: CatalogProduct,
  keyword: string,
) {
  return [
    product.name,
    product.nameZh,
    product.category,
    product.categoryZh,
  ].some((value) => value?.toLowerCase().includes(keyword));
}

export function catalogNamesBySlug(roots: unknown): Map<string, string> {
  const names = new Map<string, string>();
  const visit = (nodes: unknown, depth: number) => {
    if (!Array.isArray(nodes) || depth > 4) return;
    for (const node of nodes) {
      if (node && typeof node === "object") {
        const { slug, name, children } = node as {
          slug?: unknown;
          name?: unknown;
          children?: unknown;
        };
        const label =
          typeof name === "string" ? name.replace(/\s+/g, " ").trim() : "";
        if (
          typeof slug === "string" &&
          label &&
          !/^(?:new product|new category|新产品|新分类)$/i.test(label)
        )
          names.set(slug, label);
        visit(children, depth + 1);
      }
    }
  };
  visit(roots, 0);
  return names;
}
