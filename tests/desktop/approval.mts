import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import {
  applyCommand,
  emptyState,
  type AppState,
} from "../../shared/domain.ts";
import { mailAccount } from "../../shared/mail/accounts.ts";
import { button, capture, command, state, type Scenario } from "./fixture.mts";

const first = "sender-a@example.com",
  second = "sender-b@example.com";
export function pausedSenders(s: AppState) {
  s.queuePaused = s.manualQueuePaused = s.automaticMailPaused = true;
  Object.assign(s.settings, {
    mailTransport: "smtp",
    smtpHost: "smtp.test.invalid",
    smtpUser: first,
    smtpPasswordSet: true,
  });
  s.settings.mailAccounts = [
    mailAccount(s.settings),
    mailAccount({ ...s.settings, smtpUser: second }),
  ];
  s.companyProfiles = {
    [first]: {
      ...s.company,
      name: "Company A",
      attachBusinessCard: false,
      signature: "Signed A",
    },
    [second]: {
      ...s.company,
      name: "Company B",
      attachBusinessCard: true,
      signature: "Signed B",
    },
  };
  return s;
}

export const approval: Scenario = async (desktop) => {
  const initial = pausedSenders(
    applyCommand(emptyState(), {
      type: "import",
      customers: [1, 2].map((i) => ({
        name: "Client " + i,
        email: i === 1 ? "buyer@example.com" : "",
        website: "",
        country: "",
        industry: "",
        contact: "",
      })),
    }),
  );
  for (const c of initial.customers) {
    c.status = "review";
    c.drafts = [
      {
        version: 1,
        createdAt: new Date().toISOString(),
        company: initial.companyProfiles![first],
        subject: "Version One",
        body: "First draft.\n\nSigned A",
        translation: {
          language: "zh-CN",
          subject: "中文测试",
          body: "正文",
          sourceSubject: "Version One",
          sourceBody: "First draft.\n\nSigned A",
        },
      },
    ];
  }
  desktop.seed(initial);
  const { page } = await desktop.open();
  const id = initial.customers[0].id;
  const row = (name: string) =>
    page.locator("tbody tr").filter({ hasText: name }).first();
  const modal = page.getByRole("dialog");
  const pending = button(page, "批准并排队");
  const latest = async () => (await state(page)).customers[0];
  await button(page, "审批中心").click();
  await row("Client 1").click();
  await expect(page.locator(".mail-editor-meta")).toContainText("版本 1");
  await expect(button(page, "中文翻译")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await button(page, "原文").click();
  await expect(page.getByRole("textbox", { name: "邮件主题" })).toHaveValue(
    "Version One",
  );
  await button(page, "批准").click();
  await expect(pending).toBeEnabled();
  await expect(modal).toContainText("Version One");
  await expect(modal.frameLocator("iframe").locator("body")).toContainText(
    "Signed A",
  );
  await command(page, {
    type: "edit",
    id,
    expectedVersion: 1,
    subject: "Version Two",
    body: "New version.\n\nSigned A",
  });
  await expect(page.locator(".mail-editor-meta")).toContainText("版本 2");
  await expect(pending).toBeDisabled();
  await expect(modal.getByRole("alert")).toContainText("重新预览");
  await expect(modal).toContainText("Version One");
  assert.equal((await latest()).status, "review");
  await button(page, "取消").click();
  await row("Client 1").click();
  await button(page, "批准").click();
  await expect(modal).toContainText("Version Two");
  await pending.click();
  await expect(modal).toHaveCount(0);
  const approved = await latest();
  assert.equal(approved.status, "queued");
  assert.equal(approved.senderAccount, first);
  assert.equal(approved.drafts.at(-1)?.approvedVersion, 2);
  assert.equal(approved.drafts.at(-1)?.translation, undefined);
  await command(page, { type: "cancel", ids: [id] });
  await row("Client 1").click();
  await button(page, "发送").click();
  await modal.getByRole("combobox", { name: "队列发件账号" }).click();
  await page.getByRole("option", { name: /sender-b@example/ }).click();
  const reapprove = button(page, "重新批准并排队");
  await expect(reapprove).toBeDisabled();
  await expect(modal.frameLocator("iframe").locator("body")).toContainText(
    "Signed B",
  );
  await expect(modal.frameLocator("iframe").locator("body")).not.toContainText(
    "Signed A",
  );
  await expect(
    modal.frameLocator("iframe").locator("img").first(),
  ).toBeVisible();
  await expect(modal.locator(".approval-confirm")).toHaveCSS(
    "flex-direction",
    "row",
  );
  await expect(page.locator(".toast")).toHaveCount(0);
  await capture(page, "approval-switch");
  await modal.getByRole("checkbox").check();
  await reapprove.click();
  await expect(modal).toHaveCount(0);
  const switched = await latest();
  assert.equal(switched.senderAccount, second);
  assert.equal(switched.drafts.at(-1)?.approvedVersion, 3);
  assert.equal(switched.drafts.at(-1)?.approvedCompany?.name, "Company B");
  assert.equal(switched.drafts.at(-1)?.body, "New version.\n\nSigned B");

  await row("Client 2").click();
  await button(page, "批准").click();
  await expect(modal.getByRole("alert")).toContainText("有效邮箱");
  await expect(modal.locator(".button.primary")).toBeDisabled();
  await button(page, "取消").click();
  const subject = page.getByRole("textbox", { name: "邮件主题" });
  await button(page, "编辑邮件").click();
  await subject.fill("Unsaved local changes");
  await expect(button(page, "删除开发信")).toBeDisabled();
  await command(page, {
    type: "edit",
    id: initial.customers[1].id,
    expectedVersion: 1,
    subject: "Concurrent revision",
    body: "Newer",
  });
  await expect(page.locator(".save-bar").getByRole("alert")).toContainText(
    "已产生新版",
  );
  await expect(subject).toHaveValue("Unsaved local changes");
  await subject.press("Control+s");
  assert.equal((await state(page)).customers[1].drafts.length, 2);
  page.once("dialog", (dialog) => void dialog.accept());
  await button(page, "载入最新版本").click();
  await expect(subject).toHaveValue("Concurrent revision");
  await button(page, "编辑邮件").click();
  await subject.fill("Verified local changes");
  await subject.press("Control+s");
  await expect(page.locator(".mail-editor-meta")).toContainText("版本 3");
  await expect(subject).toHaveValue("Verified local changes");
  await button(page, "发送中心").click();
  await expect(row("Client 1")).toBeVisible();
  await expect(row("Client 2")).toHaveCount(0);
  assert.ok((await state(page)).manualQueuePaused);
  await desktop.close();
  const reopened = await desktop.open();
  const persisted = await state(reopened.page);
  assert.deepEqual(
    persisted.customers.map((c) => c.status),
    ["queued", "review"],
  );
  assert.equal(persisted.customers[0].senderAccount, second);
  assert.ok(persisted.automaticMailPaused);
};
