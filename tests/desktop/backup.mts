import { deletionRequest } from "../../shared/customers/review.js";
import ExcelJS from "exceljs";
import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { stat, writeFile, readdir } from "node:fs/promises";
import { applyCommand, emptyState } from "../../shared/domain.ts";
import { businessCardImage } from "../../shared/mail/business-card.ts";
import { exportBusiness } from "../../shared/backup.ts";
import { readBackupFile } from "../../electron/workspace/backup-files.ts";
import { button, command, state, type Scenario } from "./fixture.mts";

const template = (withCard: boolean) => {
  const customers = Array.from({ length: 100 }, (_, i) => ({
    name: "Prospect " + i,
    email: "buyer" + i + "@example.com",
    website: "",
    country: "",
    industry: "",
    contact: "",
  }));
  const s = applyCommand(emptyState(), { type: "import", customers });
  s.queuePaused = s.manualQueuePaused = true;
  if (withCard) s.company.cardImage = businessCardImage(s.company);
  const createdAt = "2025-02-01T10:00:00.000Z";
  const subject = "Catalog";
  const body = "Sample mail";
  s.sendRecords = s.customers.map((c, index) => {
    c.status = "sent";
    c.drafts = [
      {
        version: 1,
        createdAt,
        company: s.company,
        approvedCompany: s.company,
        approvedVersion: 1,
        approvedRecipient: c.email,
        subject,
        body,
      },
    ];
    return {
      id: "send-" + index,
      customerId: c.id,
      company: s.company,
      version: 1,
      to: c.email,
      from: "fixture@example.com",
      subject,
      body,
      submittedAt: createdAt,
      status: "sent",
    };
  });
  return s;
};

export const backup: Scenario = async (desktop) => {
  const sample = template(true);
  const source = join(desktop.directory, "monitored.xlsx");
  async function writeSource(name: string, email: string) {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet("Customers");
    sheet.addRows([
      ["公司名称", "邮箱"],
      [name, email],
    ]);
    await book.xlsx.writeFile(source);
  }
  sample.settings.customerImportPath = source;
  await writeSource("Prospect 0", "buyer0@example.com");
  desktop.seed(sample);
  const { page, app } = await desktop.open();
  const file = join(desktop.directory, "business.json");
  await app.evaluate(({ dialog }, path) => {
    Object.assign(dialog, {
      async showSaveDialog() {
        return { canceled: false, filePath: path };
      },
      async showOpenDialog() {
        return { canceled: false, filePaths: [path] };
      },
    });
  }, file);
  const panel = page.locator(".workspace-panel");
  const settings = async () => {
    await button(page, "设置").click();
    await expect(panel).toBeVisible();
  };
  const restore = async () => {
    await button(page, "恢复备份").click();
    await expect(button(page, "确认恢复")).toBeEnabled({ timeout: 20000 });
    await Promise.all([
      page.waitForEvent("load", { timeout: 30000 }),
      button(page, "确认恢复").click(),
    ]);
    await expect(page.locator(".page-heading h1")).toContainText("客户", {
      timeout: 20000,
    });
  };
  const summary = () =>
    page.evaluate(async () => {
      const s = await window.intelmail!.getState();
      return {
        customers: s.customers.length,
        records: s.sendRecords?.length,
        customer: s.customers[0].status,
        record: s.sendRecords?.[0].status,
        paused: !!s.manualQueuePaused && !!s.automaticMailPaused,
        blocked: s.customers[1].blocked,
        approval: s.customers[0].drafts[0].approvedVersion ?? null,
      };
    });
  await settings();
  await expect(panel.locator(".workspace-import-meta")).toContainText(
    "新增 0",
    { timeout: 15000 },
  );
  await button(page, "导出业务备份").click();
  await expect(panel.getByRole("status")).toContainText("业务备份已导出", {
    timeout: 30000,
  });
  assert.ok((await stat(file)).size < 1_000_000);
  assert.equal((await readBackupFile(file)).data.customers.length, 100);
  await command(
    page,
    deletionRequest("customer-delete", [sample.customers.at(-1)!]),
  );
  await command(page, {
    type: "contact-rule",
    email: sample.customers[1].email,
    reason: "unsubscribe",
    note: "Newer than backup",
  });
  assert.equal((await summary()).customers, 99);
  await restore();
  const sent = {
    customers: 100,
    records: 100,
    customer: "sent",
    record: "sent",
    paused: true,
    blocked: true,
    approval: null,
  };
  assert.deepEqual(await summary(), sent);
  const folder = join(desktop.directory, "backups");
  const recovery = (await readdir(folder)).find((file) =>
    file.startsWith("workspace-"),
  );
  assert.ok(
    recovery &&
      (await readBackupFile(join(folder, recovery))).data.customers.length ===
        99,
  );

  const interrupted = template(false);
  interrupted.customers[0].status = "sending";
  interrupted.sendRecords![0].status = "sending";
  await writeFile(file, JSON.stringify(exportBusiness(interrupted)));
  await settings();
  await restore();
  assert.deepEqual(await summary(), {
    ...sent,
    customer: "uncertain",
    record: "uncertain",
  });
  await assert.rejects(
    command(
      page,
      deletionRequest("customer-delete", [(await state(page)).customers[0]]),
    ),
    /先核查/,
  );
  await command(page, {
    type: "resolve-send",
    id: interrupted.customers[0].id,
    attemptId: "send-0",
    outcome: "sent",
    note: "Synthetic confirmation",
  });
  assert.deepEqual(await summary(), sent);
  await writeFile(file, "{");
  await settings();
  await button(page, "恢复备份").click();
  await expect(panel.getByRole("alert")).toContainText("JSON");
  assert.deepEqual(await summary(), sent);
  assert.equal((await state(page)).contactRules?.length, 1);

  await expect(panel.locator(".workspace-import-meta")).toContainText("已暂停");
  await writeSource("New entry", "new-row@example.com");
  await button(page, "仅同步一次").click();
  await expect(panel.locator(".workspace-import-meta")).toContainText(
    "新增 1",
    { timeout: 15000 },
  );
  const once = await state(page);
  assert.equal(once.customers.length, 101);
  assert.equal(once.settings.customerImportPaused, true);
  await panel.getByRole("button", { name: "恢复", exact: true }).click();
  await expect(panel.locator(".workspace-import-meta")).toContainText("监控中");
  await button(page, "取消监控").click();
  await expect(panel.locator(".workspace-import-meta")).toHaveCount(0);
  assert.equal((await state(page)).settings.customerImportPath, "");
};
