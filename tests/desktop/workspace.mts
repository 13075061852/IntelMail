import { expect, type Page } from "@playwright/test";
import assert from "node:assert/strict";
import { button, capture, command, state, type Scenario } from "./fixture.mts";

async function editCompany(page: Page) {
  await button(page, "公司资料").click();
  const name = page.locator('input[name="name"]').first();
  await name.fill("Unsaved company");
  await button(page, "客户").click();
  await expect(
    page.getByRole("dialog", { name: "有未保存的修改" }),
  ).toBeVisible();
  await button(page, "继续编辑").click();
  await expect(name).toHaveValue("Unsaved company");
  await name.fill("Fixture company");
  await button(page, "保存资料").click();
  await expect
    .poll(async () => (await state(page)).company.name)
    .toBe("Fixture company");
  const card = page.getByRole("switch", { name: "附带名片", exact: true });
  await expect(card).toBeChecked();
  await card.click();
  await expect(page.locator(".company-card-frame").first()).toHaveClass(
    /disabled/,
  );
  await card.click();
  await button(page, "编辑名片").click();
  await page.getByLabel("选择名片图片").setInputFiles({
    name: "card.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAMgAAABkCAYAAADDhn8LAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAHpSURBVHhe7dOxaQMAFENBb5EpMkHmzZxOaRDhNzFIhCuuUSl4j4+vzyfwu0cOwItA4CAQOAgEDgKBg0DgIBA4CAQOAoGDQOAgEDgIBA4CgYNA4CAQOAgEDgKBg0DgIBA4vD2Q5/eDP8g/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8k663BwL/iUDgIBA4CAQOAoGDQOAgEDgIBA4CgYNA4CAQOAgEDgKBg0DgIBA4CAQOAoGDQOAgEDgIBA4/Z+4Rl90dX3UAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  await expect(page.locator(".card-image-preview img")).toHaveAttribute(
    "src",
    /^data:image\/png;base64,/,
  );
  await button(page, "保存名片").click();
  await expect
    .poll(async () =>
      (await state(page)).company.cardImage?.startsWith(
        "data:image/png;base64,",
      ),
    )
    .toBe(true);
  await button(page, "编辑名片").click();
  await button(page, "恢复内置名片").click();
  await button(page, "保存名片").click();
  await expect
    .poll(async () => !!(await state(page)).company.cardImage)
    .toBe(false);
}

export const workspace: Scenario = async (desktop) => {
  const { page } = await desktop.open();
  await editCompany(page);
  await button(page, "客户").click();
  const email = "optout@example.com";
  await command(page, {
    type: "contact-rule",
    email,
    reason: "unsubscribe",
    note: "fixture",
  });
  await button(page, "查看示例").click();
  await expect(page.getByText("Northline Studio").first()).toBeVisible();
  const demo = await state(page);
  assert.ok(demo.demo && demo.customers.every((c) => c.id.startsWith("demo-")));
  const sample = demo.customers[0];
  await command(page, { type: "block", ids: [sample.id] });
  await button(page, "退出示例 · 修改不保存").click();
  await expect(button(page, "查看示例")).toBeVisible();
  const clean = await state(page);
  assert.equal(clean.demo, false);
  assert.equal(clean.customers.length, 0);
  assert.equal(clean.contactRules?.length, 1);
  assert.equal(clean.company.name, "Fixture company");

  await button(page, "查看示例").click();
  await expect(page.getByText("Northline Studio").first()).toBeVisible();
  await button(page, "导入客户").click();
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name: "customers.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(
        "Company Name,Email,Phone\nReimported,optout@example.com,12345\nOther,buyer@example.com,555\nRemove,remove@example.com,789\n",
      ),
    });
  await button(page, "确认导入").click();
  await expect.poll(async () => (await state(page)).demo).toBe(false);
  const imported = await state(page);
  assert.equal(imported.customers.length, 3);
  assert.ok(imported.customers.find((c) => c.email === email)?.blocked);
  assert.equal(imported.customers[0].sourceRows?.[0].Phone, "12345");
  const closed = button(page, "关闭");
  if (await closed.isVisible()) await closed.click();
  await page.locator("tbody tr").filter({ hasText: "Other" }).first().click();
  await button(page, "编辑客户资料").click();
  await page
    .locator(".customer-edit-dialog input[name=contact]")
    .fill("Edited");
  await button(page, "保存修改").click();
  await expect(page.locator(".customer-edit-dialog")).toHaveCount(0);
  const edited = (await state(page)).customers.find((c) => c.name === "Other");
  assert.equal(edited?.contact, "Edited");
  assert.equal(edited?.sourceRows?.[0].Phone, "555");
  const search = page.getByRole("textbox", { name: "搜索客户" });
  await search.fill("remove@example.com");
  await page.locator("tbody tr").filter({ hasText: "Remove" }).first().click();
  await button(page, "删除客户").click();
  await page
    .locator(".mail-delete-dialog")
    .getByRole("button", { name: "删除", exact: true })
    .click();
  await expect.poll(async () => (await state(page)).customers.length).toBe(2);
  await search.fill("");
  await expect(page.locator(".detail-pane").first()).not.toContainText(
    "remove@example.com",
  );
  await desktop.close();
  const { page: reopened } = await desktop.open();
  const saved = await state(reopened);
  assert.equal(saved.customers.length, 2);
  assert.equal(saved.demo, false);
  assert.equal(saved.company.name, "Fixture company");
  assert.equal(saved.contactRules?.[0].reason, "unsubscribe");
  assert.ok(saved.customers.find((c) => c.email === email)?.blocked);
  assert.equal(
    saved.customers.find((c) => c.id === edited?.id)?.contact,
    "Edited",
  );
  for (const size of [
    { width: 800, height: 600 },
    { width: 1440, height: 930 },
  ]) {
    await reopened.setViewportSize(size);
    for (const name of [
      "客户",
      "审批中心",
      "发送中心",
      "邮箱",
      "公司资料",
      "邮件模板",
      "设置",
    ]) {
      await button(reopened, name).click();
      if (name === "邮箱")
        await expect(reopened.locator(".gmail-page")).toBeVisible();
      else await expect(reopened.locator("h1").first()).toContainText(name);
      await expect
        .poll(
          () =>
            reopened.evaluate(
              () => document.documentElement.scrollWidth - innerWidth,
            ),
          { message: name + " has horizontal overflow" },
        )
        .toBeLessThanOrEqual(1);
      if (["客户", "设置", "邮箱"].includes(name))
        await capture(reopened, name + "-" + size.width);
      if (name === "客户" && size.width === 800) {
        const search = reopened.getByRole("textbox", { name: "搜索客户" });
        await search.fill("buyer@example.com");
        await reopened.locator("tbody tr").filter({ hasText: "Other" }).click();
        await expect(search).toBeHidden();
        await button(reopened, "返回列表").click();
        await expect(search).toBeVisible();
        await expect(search).toHaveValue("buyer@example.com");
        await search.fill("");
      }
    }
  }
};
