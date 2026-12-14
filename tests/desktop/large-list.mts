import {
  customerRevision,
  deletionRequest,
} from "../../shared/customers/review.js";
import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { applyCommand, emptyState } from "../../shared/domain.ts";
import { button, capture, command, type Scenario } from "./fixture.mts";

export const largeList: Scenario = async (desktop) => {
  const count = 25000;
  const seed = applyCommand(emptyState(), {
    type: "import",
    customers: Array.from({ length: count }, (_, i) => ({
      name: "Buyer " + (i + 1),
      email: "sales" + (i + 1) + "@example.com",
      website: "",
      country: i % 2 ? "China" : "Canada",
      contact: "Buyer contact " + (i + 1),
      industry: "",
      sourceRows: [{ CustomColumn: "Record-" + (i + 1) }],
    })),
  });
  desktop.seed(seed);
  const started = performance.now();
  const { page } = await desktop.open();
  const rendered = page.locator(
    ".virtual-customer-table [data-customer-index]",
  );
  await expect(rendered.first()).toBeVisible({ timeout: 25000 });
  const bootMs = performance.now() - started;
  assert.ok((await rendered.count()) < 60);
  const view = page.locator(".table-scroll");
  await view.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(rendered.last()).toHaveAttribute(
    "data-customer-index",
    String(count - 1),
  );
  await expect(rendered.last()).toBeInViewport();
  await rendered.last().focus();
  await page.keyboard.press("ArrowUp");
  await expect(rendered.nth(-2)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.locator(".detail-pane")).toContainText("Buyer 25000");
  const search = page.getByRole("textbox", { name: "搜索客户" });
  const searchStart = performance.now();
  await search.fill("Record-25000");
  await expect(rendered).toHaveCount(1);
  await expect(rendered.first()).toContainText("Buyer 25000");
  const searchMs = performance.now() - searchStart;
  await button(page, "编辑客户资料").click();
  const contact = page.locator(".customer-edit-dialog input[name=contact]");
  await contact.fill("Temporary edit");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "有未保存的修改" }),
  ).toBeVisible();
  await button(page, "继续编辑").click();
  await expect(contact).toHaveValue("Temporary edit");
  await contact.fill("Updated contact");
  const editStart = performance.now();
  await contact.press("Control+s");
  await expect(rendered.first()).toContainText("Updated contact");
  const editMs = performance.now() - editStart;
  await capture(page, "large-search");
  await search.fill("");
  await expect(page.locator(".virtual-customer-table")).toHaveAttribute(
    "aria-rowcount",
    "25001",
  );
  await expect(rendered.first()).toHaveAttribute("data-customer-index", "0");
  assert.ok((await rendered.count()) < 60);
  await page
    .getByRole("checkbox", { name: "全选当前列表", exact: true })
    .check();
  const remove = page
    .locator(".selection-bar")
    .getByRole("button", { name: "删除 25000", exact: true });
  await expect(remove).toBeEnabled();
  const deleteStart = performance.now();
  await remove.click();
  const confirm = page.getByRole("dialog", { name: "删除 25000 位客户" });
  await expect(confirm).toBeVisible();
  const previewMs = performance.now() - deleteStart;
  const first = seed.customers[0];
  await command(page, {
    type: "customer-edit",
    expected: customerRevision(first),
    id: first.id,
    customer: { ...first, name: "Changed while reviewing" },
  });
  await expect(confirm.getByText(/客户或邮件已变化/)).toBeVisible();
  await assert.rejects(
    command(
      page,
      deletionRequest("customer-delete", [first, seed.customers[1]]),
    ),
    /客户或邮件已变化/,
  );
  await assert.rejects(
    command(page, {
      type: "customer-edit",
      id: first.id,
      expected: customerRevision(first),
      customer: { ...first, name: "Stale profile" },
    }),
    /客户资料已经变化/,
  );
  assert.equal(
    await page.evaluate(
      async () => (await window.intelmail!.getState()).customers[0].name,
    ),
    "Changed while reviewing",
  );
  await expect(
    confirm.getByRole("button", { name: "删除 25000", exact: true }),
  ).toBeDisabled();
  await confirm.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.locator(".virtual-customer-table")).toHaveAttribute(
    "aria-rowcount",
    "25001",
  );
  console.log("25k delete confirmation ms", Math.round(previewMs));
  console.log(
    "25k visible rows",
    await rendered.count(),
    "boot ms",
    Math.round(bootMs),
    "search ms",
    Math.round(searchMs),
    "edit ms",
    Math.round(editMs),
  );
};
