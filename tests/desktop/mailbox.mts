import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { applyCommand, emptyState } from "../../shared/domain.ts";
import { button, capture, state, type Scenario } from "./fixture.mts";

type Offline = {
  imMailbox: { trash: { account: string; ids: string[] }[]; label: string[][] };
  imReview: { result: { sends: number } };
};
export const mailbox: Scenario = async (desktop) => {
  const seed = applyCommand(emptyState(), {
    type: "import",
    customers: [0, 1].map((index) => ({
      name: "Local " + index,
      email: "buyer" + index + "@example.com",
      country: "",
      industry: "",
      website: "",
      contact: "",
    })),
  });
  seed.settings.mailTransport = "google-api";
  seed.manualQueuePaused = seed.queuePaused = true;
  desktop.seed(seed);
  const { page, app } = await desktop.open("mailbox");
  const getCalls = () =>
    app.evaluate(() => (globalThis as unknown as Offline).imMailbox);
  const select = page.getByRole("combobox", { name: "切换已保存邮箱" });
  const modal = page.getByRole("dialog");
  const row = (subject: string) =>
    page.locator(".gmail-row").filter({ hasText: subject });
  const body = page.frameLocator(".gmail-page iframe").locator("body");
  await button(page, "邮箱").click();
  await expect(row("Test 1 a")).toBeVisible();
  await row("Test 1 a").click();
  await expect(body).toContainText("For inbox-a@example.com only");
  await expect
    .poll(() => body.evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeLessThanOrEqual(3);
  await expect(body.locator("img[src^='https:']")).toHaveCount(0);
  await expect(body.locator("img[src^='data:']")).toHaveCount(1);
  await expect(body.locator(".mail-image-placeholder")).toHaveCount(1);
  await expect(body.locator(".mail-image-placeholder")).toHaveText(
    "Product & order details",
  );
  await expect(page.locator(".received-images")).toContainText("2 张外部图片");
  await capture(page, "inbox");
  const reader = page.locator(".gmail-page iframe");
  await expect(reader).toHaveAttribute("srcdoc", /img-src data: blob:;/);
  await expect(reader).not.toHaveAttribute(
    "srcdoc",
    /images\.example\.invalid/,
  );
  await button(page, "显示本封图片").click();
  await expect(body.locator("img[src^='https:']")).toHaveCount(2);
  await expect(body.locator(".mail-image-placeholder")).toHaveCount(0);
  await expect(reader).toHaveAttribute("srcdoc", /img-src data: blob: https:;/);
  await button(page, "一键已读").click();
  await expect(page.locator(".mail-operation-error")).toContainText(
    "批量标记已读",
  );
  await button(page, "一键已读").click();
  await expect(page.locator(".gmail-row.unread")).toHaveCount(0);
  assert.equal((await getCalls()).label.length, 2);

  // Open a real confirmation, then switch externally while it is visible.
  await page.locator(".gmail-delete-button").click();
  await expect(modal).toContainText("inbox-a@example.com");
  await expect(select).toBeDisabled();
  await page.evaluate(() =>
    window.intelmail!.gmailAction({
      type: "switch-mailbox",
      accountId: "google:inbox-b@example.com",
    }),
  );
  await expect(modal).toHaveCount(0);
  await expect(row("Test 2 a")).toBeVisible();
  await row("Test 2 a").click();
  await expect(body).toContainText("For inbox-b@example.com only");
  await expect(button(page, "显示本封图片")).toBeVisible();
  await expect(reader).toHaveAttribute("srcdoc", /img-src data: blob:;/);
  await expect(body.locator("img[src^='https:']")).toHaveCount(0);
  assert.equal((await getCalls()).trash.length, 0);
  await button(page, "批量选择").click();
  await row("Test 2 a").click();
  await row("Test 2 b").click();
  await button(page, "批量删除").click();
  await expect(modal).toContainText("inbox-b@example.com");
  await button(page, "删除 2 封").click();
  await expect(modal.getByRole("alert")).toContainText("余下 1 封未确认");
  await modal.getByRole("button", { name: "刷新核查" }).click();
  await expect(row("Test 2 a")).toHaveCount(0);
  await expect(row("Test 2 b")).toHaveAttribute("aria-pressed", "true");
  assert.deepEqual((await getCalls()).trash, [
    { account: "inbox-b@example.com", ids: ["a", "b"] },
  ]);
  await button(page, "完成").click();

  await button(page, "写邮件").click();
  await page.getByLabel("收件邮箱", { exact: true }).fill("buyer0@example.com");
  await page.getByLabel("邮件主题（手动）").fill("Local draft");
  await page.getByLabel("邮件正文（手动）").fill("This remains on the device");
  await button(page, "保存草稿").click();
  await expect.poll(async () => (await state(page)).mailDrafts?.length).toBe(1);
  await page.getByLabel("收件邮箱", { exact: true }).fill("buyer1@example.com");
  await button(page, "保存草稿").click();
  await expect
    .poll(async () => (await state(page)).mailDrafts?.[0].to)
    .toBe("buyer1@example.com");
  assert.equal(
    (await state(page)).mailDrafts![0].customerId,
    seed.customers[1].id,
  );
  await button(page, "关闭弹窗").click();
  await button(page, "草稿与发件记录").click();
  await page.getByLabel("搜索本机草稿").fill("Local");
  await button(page, "归档 Local draft").click();
  await button(page, "已归档 1").click();
  await button(page, "取消归档 Local draft").click();
  await button(page, "未完成 1").click();
  await page.locator(".mail-draft-row").first().click();
  await expect(page.getByLabel("邮件正文（手动）")).toHaveValue(
    "This remains on the device",
  );
  assert.equal(
    await app.evaluate(
      () => (globalThis as unknown as Offline).imReview.result.sends,
    ),
    0,
  );
};
