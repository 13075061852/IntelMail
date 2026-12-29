import assert from "node:assert/strict";
import test from "node:test";
import { WebsiteInquiries } from "../electron/website/inquiries";
import {
  fetchDawnriseProductCatalog,
  ProductCatalogCache,
} from "../electron/website/product-catalog";
import { catalogProductKey } from "../shared/website/product-catalog";
import {
  websiteApiOrigin,
  websiteNewsWrite,
  websiteNewsIllustrate,
} from "../shared/website/news";
import {
  catalogEntryFor,
  savedWebsiteCatalog,
  updateWebsiteCatalog,
  websiteCatalog,
} from "../shared/website/admin";
import {
  productMaterialIndex,
  websiteProductText,
  withWebsiteProductText,
} from "../shared/website/product-languages";

const product = (slug: string, parent_slug: string | null) => ({
  slug,
  parent_slug,
  name_en: slug,
  name_zh: "",
  sort_order: 1,
  is_listed: 1,
});
const copy = (name: string) => ({
  name,
  subtitle: "",
  featureTitle: "",
  featureBody: "",
  highlights: [],
  specs: [],
});
const profile = (slug: string) => ({
  slug,
  code: "T-01",
  subtitle_en: "",
  subtitle_zh: "",
  highlights_en: "[]",
  highlights_zh: "[]",
  feature_title_en: "",
  feature_title_zh: "",
  feature_body_en: "",
  feature_body_zh: "",
  specs_en: "[]",
  specs_zh: "[]",
  gallery_json: '{"studio":"/media/cms/example.webp","custom":"preserve"}',
  translations: { it: copy("Tenda") },
  translationFallbacks: { es: copy("Tienda") },
});
const catalog = websiteCatalog.parse({
  products: [
    product("new-category-1", null),
    product("tents", "new-category-1"),
    product("empty", "new-category-1"),
    product("new-product-1", "tents"),
    product("canopy", "tents"),
  ],
  profiles: [profile("new-product-1"), profile("canopy")],
});

test("category edits preserve separate website content; no fake profiles or silent profile removal", () => {
  for (const slug of ["new-category-1", "tents", "empty"]) {
    const previous = catalogEntryFor(catalog, slug)!;
    const entry = { product: { ...previous.product, name_en: "Shelters" } };
    const updated = updateWebsiteCatalog(catalog, previous, entry);
    assert.deepEqual(updated.profiles, catalog.profiles);
    assert.equal(catalogEntryFor(updated, slug)?.product.name_zh, "Shelters");
    assert.throws(
      () =>
        updateWebsiteCatalog(catalog, previous, {
          ...entry,
          profile: profile(slug),
        }),
      /分类译名/,
    );
  }
  const leaf = catalogEntryFor(catalog, "canopy")!;
  assert.throws(
    () => updateWebsiteCatalog(catalog, leaf, { product: leaf.product }),
    /详情缺失/,
  );
  assert.throws(
    () =>
      updateWebsiteCatalog(catalog, null, {
        product: product("too-deep", "tents"),
      }),
    /二级分类/,
  );
});

test("catalog rejects orphan profiles, cycles and conflicting rename acknowledgements", () => {
  const malformed = [
    { ...catalog, profiles: [...catalog.profiles, profile("missing")] },
    { ...catalog, profiles: [...catalog.profiles, profile("canopy")] },
    { ...catalog, products: [...catalog.products, product("tents", null)] },
    { products: [product("a", "b"), product("b", "a")], profiles: [] },
    { products: [product("a", "missing")], profiles: [] },
  ];
  for (const item of malformed) {
    const readable = websiteCatalog.parse(item);
    assert.throws(
      () =>
        updateWebsiteCatalog(readable, null, { product: product("new", null) }),
      /已阻止保存/,
    );
  }
  assert.throws(
    () => savedWebsiteCatalog(catalog, { canopy: "tents" }),
    /冲突/,
  );
});

test("catalog PUT sends changed translations only and applies Worker slug acknowledgements to rows, parents and details", async () => {
  let payload: unknown;
  const slugRenames = {
    "new-product-1": "camp-tent",
    "new-category-1": "camp",
  };
  const client = new WebsiteInquiries(async (url, init) => {
    const { pathname, search } = new URL(url);
    if (pathname === "/api/admin/login")
      return Response.json({ token: "YWJjZA==.fixture" });
    assert.equal(pathname, "/api/admin/product-catalog");
    if (init.method !== "PUT") {
      assert.equal(search, "?translations=1");
      return Response.json(catalog);
    }
    payload = JSON.parse(String(init.body));
    return Response.json({ ok: true, slugRenames });
  });
  await client.run({ type: "login", password: "fixture" });
  const previous = catalogEntryFor(catalog, "new-product-1")!;
  assert.equal(websiteProductText(previous, "es").name, "Tienda");
  const entry = withWebsiteProductText(previous, previous.profile!, "es", {
    name: "Tienda de campaña",
  });
  // A client may send a partial translation edit. The server merges by locale.
  delete entry.profile!.translations!.it;
  const result = await client.run({ type: "product-save", previous, entry });
  const sent = websiteCatalog.parse(payload);
  const persisted = catalogEntryFor(sent, "new-product-1")!;
  assert.deepEqual(persisted.profile?.translations, {
    es: copy("Tienda de campaña"),
  });
  assert.equal(
    catalogEntryFor(sent, "canopy")?.profile?.translations,
    undefined,
  );
  assert.ok(sent.profiles.every((row) => !row.translationFallbacks));
  assert.equal(persisted.profile?.gallery_json, previous.profile?.gallery_json);
  assert.ok(result.connected && "catalog" in result);
  assert.deepEqual(result.slugRenames, slugRenames);
  assert.equal(
    catalogEntryFor(result.catalog, "tents")?.product.parent_slug,
    "camp",
  );
  const saved = catalogEntryFor(result.catalog, "camp-tent")!;
  assert.equal(saved.profile?.slug, "camp-tent");
  assert.equal(websiteProductText(saved, "it").name, "Tenda");
  assert.equal(websiteProductText(saved, "es").name, "Tienda de campaña");
});

test("oversized UTF-8 catalog is stopped before PUT and a later save can succeed", async () => {
  const writes: string[] = [];
  const client = new WebsiteInquiries(async (url, init) => {
    if (new URL(url).pathname === "/api/admin/login")
      return Response.json({ token: "YWJjZA==.fixture" });
    if (init.method !== "PUT") return Response.json(catalog);
    writes.push(init.method);
    return Response.json({ ok: true });
  });
  await client.run({ type: "login", password: "fixture" });
  const previous = catalogEntryFor(catalog, "canopy")!;
  const save = (text: string) =>
    client.run({
      type: "product-save",
      previous,
      entry: {
        ...previous,
        profile: { ...previous.profile!, feature_body_en: text },
      },
    });
  await assert.rejects(save("帐".repeat(3 * 1024 * 1024)), /8 MB/);
  assert.equal(writes.length, 0);
  await save("Tent");
  assert.deepEqual(writes, ["PUT"]);
});

test("material uses the label or the corresponding English spec without replacing unrelated specs", () => {
  const specs = [
    { label: "Weight", value: "3 kg" },
    { label: "Outer fabric", value: "Canvas" },
  ];
  assert.equal(productMaterialIndex(specs), 1);
  const translated = [
    { label: "Peso", value: "3 kg" },
    { label: "Lona", value: "Lona" },
  ];
  assert.equal(productMaterialIndex(translated, specs), 1);
  assert.equal(productMaterialIndex(translated.slice(0, 1), specs), -1);
  const rows = (...labels: string[]) =>
    labels.map((label) => ({ label, value: "" }));
  assert.equal(
    productMaterialIndex(
      rows(
        "Outer dimensions",
        "Canopy weight",
        "Fabric density",
        "Material weight",
        "外层尺寸",
      ),
    ),
    -1,
  );
  assert.equal(
    productMaterialIndex(rows("Outer", "Canopy fabric", "Material")),
    2,
  );
  assert.equal(productMaterialIndex(rows("Outer", "Canopy material")), 1);
  assert.equal(productMaterialIndex(rows("Weight", "Canopy")), 1);
  assert.equal(
    productMaterialIndex(
      rows("Outer dimensions", "Canopy weight", "Outer fabric"),
    ),
    2,
  );
  assert.equal(productMaterialIndex(rows("Tessuto", "Peso")), 0);
});

test("public catalog and both news actions identify same-name products by slug and read unique legacy entries", async () => {
  const listed = await fetchDawnriseProductCatalog(undefined, async () =>
    Response.json({
      products: ["dome-1", "dome-2", "dome-2"].map((slug) => ({
        slug,
        name: "Dome",
        children: [],
      })),
      productProfiles: {
        "dome-1": {
          subtitle: "Solo",
          gallery: { studio: "/media/cms/solo.jpg" },
        },
        "dome-2": {
          subtitle: "Double",
          gallery: { studio: "/media/cms/double.jpg" },
        },
      },
    }),
  );
  assert.equal(listed.items.length, 2);
  assert.notEqual(
    catalogProductKey(listed.items[0]),
    catalogProductKey(listed.items[1]),
  );
  const legacy = { name: "Classic", category: "Tents", details: "Old cache" };
  const cache = new ProductCatalogCache({
    runtimeCache: () =>
      JSON.stringify({
        ...listed,
        sourceUrl: websiteApiOrigin + "/api/bootstrap?lang=en",
        items: [...listed.items, legacy],
      }),
    saveRuntimeCache: () => {},
  });
  cache.refresh = async () => listed;
  const request = {
    requestId: crypto.randomUUID(),
    productName: "Dome",
    productSlug: "dome-2",
  };
  const write = websiteNewsWrite.parse({ ...request, brief: "" });
  const image = websiteNewsIllustrate.parse({
    ...request,
    titleEn: "Title",
    excerptEn: "Two-person tent",
  });
  assert.equal(
    (await cache.forNews(write.productName, write.productSlug)).details,
    "Double",
  );
  assert.match(
    (await cache.forNews(image.productName, image.productSlug)).imageUrl ?? "",
    /double\.jpg$/,
  );
  assert.equal((await cache.forNews("Classic")).details, "Old cache");
  await assert.rejects(cache.forNews("Dome"), /同名产品/);
  await assert.rejects(cache.forNews("Dome", "removed"), /不在目录/);
});

test("lite public feed reads modern and legacy scenes, excludes empty categories and keeps products past the AI context limit", async () => {
  const children = Array.from({ length: 161 }, (_, i) => ({
    slug: "item-" + i,
    name: "Item " + i,
    children: [],
  }));
  const request = async (url: string) => {
    const { searchParams } = new URL(url);
    assert.equal(searchParams.get("lite"), "1");
    assert.equal(searchParams.get("categoryPages"), "0");
    const zh = searchParams.get("lang") === "zh";
    return Response.json({
      products: [
        { slug: "empty", name: "Empty", children: [] },
        { slug: "legacy", name: "Legacy category", children: [] },
        { slug: "category", name: zh ? "帐篷" : "Tents", children },
      ],
      productProfiles: {
        legacy: { gallery: { category: true } },
        ...Object.fromEntries(
          children.map(({ slug }) => [
            slug,
            {
              gallery: {
                sceneImages: ["/media/cms/tent.webp"],
                scenes: ["/media/cms/scene.webp"],
              },
            },
          ]),
        ),
      },
      wholesale: {},
    });
  };
  const result = await fetchDawnriseProductCatalog(undefined, request);
  assert.equal(result.items.length, 161);
  assert.equal(result.items[0].categoryZh, "帐篷");
  assert.match(result.items[0].imageUrl ?? "", /tent\.webp$/);
  assert.equal(result.items[0].galleryUrls?.length, 2);
  const fallback = await fetchDawnriseProductCatalog(result, async (url) =>
    url.includes("lang=zh")
      ? new Response(null, { status: 503 })
      : request(url),
  );
  assert.equal(fallback.items[0].categoryZh, "帐篷");
  await assert.rejects(
    fetchDawnriseProductCatalog(undefined, async () =>
      Response.json({
        products: [{ slug: "empty", name: "Empty", children: [] }],
        productProfiles: {},
      }),
    ),
    /未返回可用产品/,
  );
});
