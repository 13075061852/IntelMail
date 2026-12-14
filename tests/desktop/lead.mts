import { configureTestModel } from "./settings.mts";
import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { button, capture, state, type Scenario } from "./fixture.mts";

export const lead: Scenario = async (desktop) => {
  const { page, app } = await desktop.open("lead");
  await configureTestModel(page);
  await button(page, "客户").click();
  const modal = page.getByRole("dialog", { name: "客户开发（试用）" });
  await button(page, "客户开发").click();
  await expect(modal.getByText(/pi-web-search.*gpt-4.1-mini/)).toBeVisible({
    timeout: 20000,
  });
  await modal.getByLabel("开发需求").fill("Outdoor furniture");
  await modal.getByLabel("目标国家").fill("France");
  await button(page, "开始开发").click();
  await button(page, "后台运行").click();
  const progress = page.getByRole("region", { name: "客户开发进度" });
  await expect(progress).toContainText("离线检索中", { timeout: 12000 });
  const oldId = await page.evaluate(
    async () => (await window.intelmail!.getLeadJob())!.jobId,
  );
  await progress.getByRole("button", { name: "停止" }).click();
  await expect(progress).toContainText("已停止");
  await progress.getByRole("button", { name: "打开" }).click();
  await expect(modal.getByLabel("目标国家")).toHaveValue("France");
  await button(page, "重新开发").click();
  await expect(modal.getByText("后台运行")).toBeVisible();
  await page.evaluate((id) => window.intelmail!.cancelLeadDiscovery(id), oldId);
  assert.equal(
    await page.evaluate(
      async () => (await window.intelmail!.getLeadJob())!.running,
    ),
    true,
  );
  await app.evaluate(() =>
    (
      globalThis as unknown as { leadGate: { resolve: () => void } }
    ).leadGate.resolve(),
  );
  await modal.getByRole("checkbox").first().check();
  await capture(page, "lead-import");
  await button(page, "导入已选（1）").click();
  await expect(modal).not.toBeVisible();
  await expect(progress).not.toBeVisible();
  const final = await state(page);
  assert.equal(final.customers.length, 1);
  const customer = final.customers[0];
  assert.equal(customer.name, "Peak Design Fixture");
  assert.equal(customer.country, "France");
  assert.equal(
    customer.sourceRows?.[0]?.["线索来源"],
    "https://example.com/contact",
  );
  assert.equal(customer.drafts.length, 0);
};
