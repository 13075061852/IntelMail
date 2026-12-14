import assert from "node:assert/strict";
import test from "node:test";
import {
  catalogCategoryOptions,
  catalogNamesBySlug,
  catalogProductMatches,
  catalogProductName,
} from "../shared/website/product-catalog";

test("catalog reads Chinese labels by stable slug and skips incomplete website labels", () => {
  const names = catalogNamesBySlug([
    {
      slug: "tents",
      name: "帐篷",
      children: [
        { slug: "dome", name: "  圆顶帐篷 " },
        { slug: "placeholder", name: "New Product" },
        { slug: "missing", name: "" },
      ],
    },
  ]);
  assert.deepEqual(
    [...names],
    [
      ["tents", "帐篷"],
      ["dome", "圆顶帐篷"],
    ],
  );
});

test("operator catalog labels prefer Chinese and both languages remain searchable", () => {
  const dome = {
    name: "Dome Tent",
    nameZh: "圆顶帐篷",
    category: "Camping Tents",
    categoryZh: "露营帐篷",
  };
  const legacy = { name: "Foldable Cart", category: "Camping Wagons" };
  assert.deepEqual(catalogCategoryOptions([dome, legacy]), [
    { value: "Camping Tents", label: "露营帐篷" },
    { value: "Camping Wagons", label: "Camping Wagons" },
  ]);
  assert.equal(catalogProductName(dome), "圆顶帐篷");
  assert.equal(catalogProductName(legacy), "Foldable Cart");
  for (const query of ["dome", "圆顶", "camping", "露营"])
    assert.ok(catalogProductMatches(dome, query));
  assert.equal(catalogProductMatches(dome, "wagon"), false);
});
