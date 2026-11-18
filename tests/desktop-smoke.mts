import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const directory = await mkdtemp(join(tmpdir(), "intelmail-smoke-"));
const errors: string[] = [];
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key, value]) => key !== "ELECTRON_RUN_AS_NODE" && value !== undefined,
  ),
) as Record<string, string>;
const executablePath = process.env.INTELMAIL_TEST_EXECUTABLE;
const launchOptions = {
  executablePath,
  args: [...(executablePath ? [] : ["."]), `--user-data-dir=${directory}`],
  env,
  timeout: 30000,
};
let instance: Awaited<ReturnType<typeof electron.launch>> | undefined;
try {
  instance = await electron.launch(launchOptions);
  instance.process().stderr?.on("data", (data) => {
    const text = String(data);
    if (
      /Error|ERR_|SyntaxError/.test(text) &&
      !/示例客户不能发送真实邮件|示例空间不调用在线模型|请先配置发件邮箱|at applyCommand|at file:\/\/\/.*dist-electron/.test(
        text,
      )
    )
      errors.push(text);
  });
  const page = await instance.firstWindow();
  page.on("pageerror", (e) => errors.push(e.message));
  await expect(page.locator(".page-heading h1")).toContainText("客户");
  const bridgePresent = await page.evaluate(() => !!(window as any).intelmail);
  if (!bridgePresent)
    throw new Error(
      "Preload bridge missing; renderer incorrectly fell back to preview",
    );
  await page.getByRole("button", { name: "查看示例" }).click();
  await page.getByRole("button", { name: "公司与产品", exact: true }).click();
  const cardSwitch = page.getByRole("switch", {
    name: "附带名片",
    exact: true,
  });
  await expect(cardSwitch).toBeChecked();
  await cardSwitch.click();
  await expect(page.locator(".company-card-frame")).toHaveClass(/disabled/);
  await cardSwitch.click();
  await expect(page.locator(".company-card-frame")).not.toHaveClass(/disabled/);
  // The card editor replaces the artwork instead of editing text lines.
  await page.getByRole("button", { name: "编辑名片", exact: true }).click();
  const cardPng = join(directory, "smoke-card.png");
  await writeFile(
    cardPng,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAMgAAABkCAYAAADDhn8LAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAHpSURBVHhe7dOxaQMAFENBb5EpMkHmzZxOaRDhNzFIhCuuUSl4j4+vzyfwu0cOwItA4CAQOAgEDgKBg0DgIBA4CAQOAoGDQOAgEDgIBA4CgYNA4CAQOAgEDgKBg0DgIBA4vD2Q5/eDP8g/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8ky6BjMk/6RLImPyTLoGMyT/pEsiY/JMugYzJP+kSyJj8k663BwL/iUDgIBA4CAQOAoGDQOAgEDgIBA4CgYNA4CAQOAgEDgKBg0DgIBA4CAQOAoGDQOAgEDgIBA4/Z+4Rl90dX3UAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  await page.setInputFiles("input[aria-label='选择名片图片']", cardPng);
  await expect(page.locator(".card-image-preview img")).toHaveAttribute(
    "src",
    /^data:image\/png;base64,/,
  );
  await page.getByRole("button", { name: "保存名片", exact: true }).click();
  await expect(page.locator(".company-card-frame img")).toHaveAttribute(
    "src",
    /^data:image\/png;base64,/,
  );
  const cardState = await page.evaluate(() =>
    (window as any).intelmail.getState(),
  );
  if (!cardState.company.cardImage?.startsWith("data:image/png;base64,"))
    throw new Error("Uploaded business card was not saved");
  await page.getByRole("button", { name: "编辑名片", exact: true }).click();
  await page.getByRole("button", { name: "恢复内置名片", exact: true }).click();
  await page.getByRole("button", { name: "保存名片", exact: true }).click();
  await expect(page.locator(".company-card-frame img")).toHaveAttribute(
    "src",
    /^data:image\/jpeg;base64,/,
  );
  await page.getByRole("button", { name: "审批中心", exact: true }).click();
  await expect(
    page.locator(".table-scroll thead").locator("th.meta-col"),
  ).toHaveText(["生成时间", "用时"]);
  await page
    .locator(".table-scroll tbody tr")
    .filter({ hasText: "Northline Studio" })
    .first()
    .click();
  await expect(page.locator(".mail-editor-meta")).toContainText("版本 1");
  await expect(page.locator(".mail-editor-meta")).toContainText("生成");
  await expect(page.getByRole("textbox", { name: "邮件主题" })).toHaveValue(
    /Northline/,
  );
  const initialState = await page.evaluate(() =>
    (window as any).intelmail.getState(),
  );
  const initialBody = initialState.customers[0].drafts.at(-1).body;
  const { outreachHtml } = await import("../shared/outreach-html.js");
  const { businessCardDataUrl } = await import("../shared/business-card.js");
  const expectedHtml = outreachHtml(
    initialBody,
    initialState.company,
    businessCardDataUrl(initialState.company, initialState.settings.smtpUser),
  );
  await expect(page.locator(".mail-outreach-preview iframe")).toHaveAttribute(
    "srcdoc",
    new RegExp("<div"),
  );
  if (
    !(
      await page.locator(".mail-outreach-preview iframe").getAttribute("srcdoc")
    )?.includes(expectedHtml)
  )
    throw new Error("Preview is not using outbound HTML");
  await expect(page.locator(".mail-card-preview")).toHaveCount(0);
  const card = page
    .frameLocator(".mail-outreach-preview iframe")
    .locator("img");
  await expect(card).toBeVisible();
  await expect
    .poll(() => card.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(1600);
  await page.getByRole("button", { name: "编辑邮件", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "邮件正文", exact: true }),
  ).toHaveValue(initialBody);
  await page.getByRole("button", { name: "预览邮件", exact: true }).click();
  await expect
    .poll(() =>
      page
        .locator(".mail-outreach-preview iframe")
        .evaluate(
          (frame: HTMLIFrameElement) =>
            !!frame.contentDocument?.body &&
            frame.contentDocument.body.scrollHeight <= frame.clientHeight,
        ),
    )
    .toBe(true);
  await card.scrollIntoViewIfNeeded();
  if (process.env.INTELMAIL_CARD_SCREENSHOT)
    await page.screenshot({ path: process.env.INTELMAIL_CARD_SCREENSHOT });
  console.log(
    "Outreach preview passed: exact shared outgoing HTML, inline image loaded, no decorative labels, edit/preview preserves text",
  );
  await instance.evaluate(({ app, BrowserWindow }) => {
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const { join } = process.getBuiltinModule("node:path");
    const db = new DatabaseSync(
      join(app.getPath("userData"), "intelmail.sqlite"),
    );
    const state = JSON.parse(
      (db.prepare("SELECT value FROM state WHERE id=1").get() as any).value,
    );
    const draft = state.customers[0].drafts.at(-1);
    draft.translation = {
      language: "zh-CN",
      subject: "适合 Northline Studio 的照明方案",
      body: "Emma 您好，\n\n我们提供模块化照明产品，希望了解是否适合贵公司的项目。\n\n此致，\nAlex Chen",
      sourceSubject: draft.subject,
      sourceBody: draft.body,
    };
    db.prepare("UPDATE state SET value=? WHERE id=1").run(
      JSON.stringify(state),
    );
    db.close();
    BrowserWindow.getAllWindows()[0].webContents.send("changed");
  });
  // The saved Chinese version is what reviewers see first.
  await expect(page.locator(".translation-subject")).toHaveText(
    "适合 Northline Studio 的照明方案",
  );
  await expect(
    page.getByRole("button", { name: "中文翻译", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.frameLocator(".draft-translation iframe").locator("body"),
  ).toContainText("Emma 您好");
  await expect(
    page.getByText("中文译文仅供阅读审核，不会发送给客户。", { exact: true }),
  ).toHaveCount(0);
  if (process.env.INTELMAIL_TRANSLATION_SCREENSHOT)
    await page.screenshot({
      path: process.env.INTELMAIL_TRANSLATION_SCREENSHOT,
    });
  await page.getByRole("button", { name: "原文", exact: true }).click();
  if (
    !(
      await page.locator(".mail-outreach-preview iframe").getAttribute("srcdoc")
    )?.includes(expectedHtml)
  )
    throw new Error("Translation changed outgoing mail");
  console.log(
    "Translation UI passed: cached Chinese subject/body, original switch, outgoing mail unchanged",
  );
  await page.getByRole("button", { name: "批准", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "发送", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "编辑邮件", exact: true }).click();
  await page
    .getByRole("textbox", { name: "邮件主题" })
    .fill("A more concise introduction");
  await expect(
    page.getByRole("button", { name: "中文翻译", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "发送", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "保存修改", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "批准", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(".detail-tabs button").filter({ hasText: "版本" }),
  ).toContainText("2");
  const state = await page.evaluate(() => (window as any).intelmail.getState());
  if (state.customers[0].status !== "review")
    throw new Error("Edited draft retained approval");
  if (state.customers[0].drafts.at(-1).translation)
    throw new Error("Edited mail inherited stale translation");
  const queueError = await page.evaluate(async () => {
    try {
      await (window as any).intelmail.command({
        type: "queue",
        ids: ["demo-3"],
      });
      return "";
    } catch (e) {
      return String(e);
    }
  });
  if (!queueError.includes("示例")) throw new Error("Demo send guard failed");
  console.log(
    "Desktop smoke passed: preload, SQLite, review, approval invalidation, demo-send guard",
  );
  await page.getByRole("button", { name: "导入客户", exact: true }).click();
  // The fixed watch file is shown as a path next to its own choose button.
  await expect(
    page.getByRole("button", { name: "选择文件", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "固定名单文件路径" }),
  ).toBeEditable({ editable: false });
  const Excel = (await import("exceljs")).default;
  const workbook = new Excel.Workbook();
  const sheet = workbook.addWorksheet("Customers");
  sheet.addRow(["公司名称", "邮箱", "官网"]);
  for (let i = 0; i < 893; i++)
    sheet.addRow([`Company ${i}`, `sales${i}@example.com`, "www.example.com"]);
  await page.locator('input[type="file"]').setInputFiles({
    name: "customers-893.xlsx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
  });
  await expect(page.locator(".import-ai-summary")).toContainText("导入 893 行");
  await expect(page.locator(".import-ai-summary")).toContainText("新增 893");
  await expect(
    page.getByRole("button", { name: "确认导入", exact: true }),
  ).toBeEnabled();
  await page.locator('input[type="file"]').setInputFiles({
    name: "manual.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "Company Name,Email,Phone,Address,Title\nAcme,sales@example.com,12345,Original street,Director\nSecond Co,buyer@second.example,67890,Other street,Owner\n",
    ),
  });
  // Importing real customers also leaves the sample workspace behind.
  await expect(page.locator(".import-ai-summary")).toContainText("导入 2 行");
  await expect(page.locator(".import-ai-summary")).toContainText("重复 0");
  await expect(page.locator(".import-ai-summary")).toContainText("新增 2");
  await expect(
    page.getByRole("button", { name: "确认导入", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "确认导入", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "确认导入", exact: true }),
  ).toBeDisabled();
  const importedCustomer = await page.evaluate(async () => {
    const state = await (window as any).intelmail.getState();
    return {
      customer: state.customers.find(
        (c: any) => c.email === "sales@example.com",
      ),
      demo: state.demo,
      demoRows: state.customers.filter((c: any) => c.id.startsWith("demo-"))
        .length,
    };
  });
  if (importedCustomer.demo || importedCustomer.demoRows)
    throw new Error("Import did not leave the demo workspace");
  const imported = importedCustomer.customer;
  if (
    imported?.sourceRows?.[0]?.Phone !== "12345" ||
    imported.sourceRows[0].Title !== "Director"
  )
    throw new Error("Unmapped columns lost during real IPC import");
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "客户", exact: true }).click();
  await page
    .locator(".table-scroll tbody tr")
    .filter({ hasText: "Acme" })
    .first()
    .click();
  await expect(page.locator(".customer-original-data")).toContainText(
    "Original street",
  );
  await expect(
    page
      .locator(".customer-profile dd")
      .filter({ hasText: "sales@example.com" }),
  ).toHaveCount(1);
  await expect(
    page.locator(".customer-profile dd").filter({ hasText: "12345" }),
  ).toHaveCount(1);
  await expect(page.locator(".detail-tabs button.selected")).toContainText(
    "客户资料",
  );
  if (process.env.INTELMAIL_CUSTOMER_SCREENSHOT) {
    await page.waitForTimeout(250);
    await page.screenshot({ path: process.env.INTELMAIL_CUSTOMER_SCREENSHOT });
    await page.setViewportSize({ width: 800, height: 900 });
    await page.screenshot({
      path: process.env.INTELMAIL_CUSTOMER_SCREENSHOT.replace(
        /\.png$/,
        "-narrow.png",
      ),
    });
    if (
      await page
        .locator(".detail-pane")
        .evaluate((el) => el.scrollWidth > el.clientWidth)
    )
      throw new Error("Customer detail overflow");
    await page.setViewportSize({ width: 1440, height: 930 });
  }
  await page
    .locator(".detail-tabs")
    .getByRole("button", { name: /客户研究/ })
    .click();
  await expect(page.locator(".customer-original-data")).toHaveCount(0);
  await expect(page.locator(".detail-empty-state")).toContainText(
    "还没有客户研究",
  );
  await expect(
    page.getByRole("button", { name: "重新研究与写信", exact: true }),
  ).toHaveCount(0);
  // Customers can be edited and deleted from their detail pane.
  await page
    .locator(".detail-tabs")
    .getByRole("button", { name: /客户资料/ })
    .click();
  await page.getByRole("button", { name: "编辑客户资料", exact: true }).click();
  await page
    .locator(".customer-edit-dialog input[name=contact]")
    .fill("Edited Contact");
  await page.getByRole("button", { name: "保存修改", exact: true }).click();
  await expect(page.locator(".customer-edit-dialog")).toHaveCount(0);
  const edited = await page.evaluate(async () =>
    (await (window as any).intelmail.getState()).customers.find(
      (c: any) => c.email === "sales@example.com",
    ),
  );
  if (edited?.contact !== "Edited Contact")
    throw new Error("Customer edit did not persist");
  if (edited?.sourceRows?.[0]?.Phone !== "12345")
    throw new Error("Customer edit dropped original columns");
  const beforeDelete = await page.evaluate(
    async () => (await (window as any).intelmail.getState()).customers.length,
  );
  await page
    .getByRole("button", { name: /全部客户/ })
    .first()
    .click();
  await page.getByRole("textbox", { name: "搜索客户" }).fill("");
  // Delete a customer that no later step depends on.
  const deleteEmail = "buyer@second.example";
  await page.getByRole("textbox", { name: "搜索客户" }).fill(deleteEmail);
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await page.locator("tbody tr").first().click();
  await expect(page.locator(".detail-pane")).toBeVisible();
  const deleteTarget = await page.evaluate(async (email: string) => {
    const state = await (window as any).intelmail.getState();
    return state.customers.find((c: any) => c.email === email).id as string;
  }, deleteEmail);
  await page.getByRole("button", { name: "删除客户", exact: true }).click();
  await page
    .locator(".mail-delete-dialog")
    .getByRole("button", { name: "删除", exact: true })
    .click();
  // The pane is permanent: deleting the open customer falls back to the next one.
  await expect(page.locator(".detail-pane")).toBeVisible();
  await expect(page.locator(".detail-pane")).not.toContainText(deleteEmail);
  const afterDelete = await page.evaluate(async (id: string) => {
    const state = await (window as any).intelmail.getState();
    return {
      count: state.customers.length,
      gone: !state.customers.some((c: any) => c.id === id),
    };
  }, deleteTarget);
  if (!afterDelete.gone || afterDelete.count !== beforeDelete - 1)
    throw new Error("Customer delete did not persist");
  // Reopen the customer used by the research assertions below.
  await page.getByRole("textbox", { name: "搜索客户" }).fill("Acme");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await page.locator("tbody tr").first().click();
  await expect(page.locator(".detail-pane")).toBeVisible();
  await page.getByRole("textbox", { name: "搜索客户" }).fill("");
  await page
    .locator(".detail-tabs")
    .getByRole("button", { name: /客户研究/ })
    .click();
  console.log(
    "Customer import passed: 893 XLSX rows, all original columns retained through IPC and visible in customer details",
  );
  if (
    (await page.evaluate(() =>
      (window as any).intelmail.getGenerationProgress(),
    )) !== undefined
  )
    throw new Error("Unexpected generation on startup");
  await instance.evaluate(({ app, BrowserWindow }, id: string) => {
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const { join } = process.getBuiltinModule("node:path");
    const db = new DatabaseSync(
      join(app.getPath("userData"), "intelmail.sqlite"),
    );
    const state = JSON.parse(
      (db.prepare("SELECT value FROM state WHERE id=1").get() as any).value,
    );
    const target = state.customers.find((c: any) => c.id === id);
    if (!target)
      throw new Error(
        "Research fixture target missing: " +
          JSON.stringify({
            id,
            total: state.customers.length,
            first: state.customers.slice(0, 3).map((c: any) => c.email),
            hasAcme: state.customers.some(
              (c: any) => c.email === "sales@example.com",
            ),
          }),
      );
    target.research = `已有线索与来源：
- 用户提供：公司名 Acme；联系人 Jane Lee；职位 Director；邮箱 sales@example.com。原始表中还包含电话、地址等字段。
- 现有资料并未说明其采购计划、业务规模或是否经营户外产品，不能将这些未知信息当作既定事实。

客户画像与匹配判断：
- Director 可能参与业务或产品决策，但具体职责尚待核实。可以先询问由谁负责相关产品，而不是假设对方就是采购负责人。
- 目前只能提出条件性的产品匹配建议，不宜直接声称客户正在寻找供应商。

开发信切入点：
- 以简短的公司和产品介绍开场，询问户外装备是否与客户的项目相关。
- 如方向匹配，再提供材料、颜色、包装和样品开发的具体选项。

待核实信息：
- 客户主要业务、产品类别、采购联系人与当前需求。`;
    // Fetch caveats live beside the report and must stay out of the interface.
    target.researchNotes =
      "未取得可核实的公开网页。本次仅基于用户提供的客户资料分析，不代表已完成互联网检索。\n\n用户未提供官网；邮箱域名推测和公司名称联想不能视为已核实事实。";
    db.prepare("UPDATE state SET value=? WHERE id=1").run(
      JSON.stringify(state),
    );
    db.close();
    BrowserWindow.getAllWindows()[0].webContents.send("changed");
  }, importedCustomer.customer.id);
  await expect(page.locator(".research-section h3").first()).toHaveText(
    "已有线索与来源",
  );
  await expect(page.locator(".research-introduction")).toHaveCount(0);
  await expect(page.locator(".research-report")).not.toContainText(
    "用户未提供官网",
  );
  await expect(page.locator(".detail-pane")).not.toContainText(
    "用户未提供官网",
  );
  await instance.evaluate(async ({ app, BrowserWindow }) => {
    const { join } = process.getBuiltinModule("node:path");
    const { createRequire } = process.getBuiltinModule("node:module");
    const require = createRequire(join(app.getAppPath(), "package.json"));
    const { GenerationTracker } = require(
      join(app.getAppPath(), "dist-electron/electron/generation-progress.js"),
    );
    const tracker = new GenerationTracker((p: any) =>
      BrowserWindow.getAllWindows()[0].webContents.send(
        "generation:progress",
        p,
      ),
    );
    (globalThis as any).__progressFixture = tracker;
    tracker.start(
      12,
      5,
      Array.from({ length: 12 }, (_, i) => ({
        id: i === 0 ? "fixture" : String(i + 1),
        name: `待处理客户 ${i + 1}`,
      })),
    );
    for (const [i, name] of [
      "Acme International — Outdoor Equipment & Design Partnerships, North America & Pacific Sales Operations",
      "Wildebeest",
      "Sky View Tents",
      "Big Fish",
      "North Country Blinds",
    ].entries())
      tracker.customer(i === 0 ? "fixture" : String(i + 1), name, i + 1);
    tracker.update("fetching", "正在读取 example.com 的公开页面", "fixture");
    tracker.update("drafting", "独立智能体正在分析客户资料并撰写邮件", "2");
    tracker.update("drafting", "独立智能体正在分析采购需求并撰写邮件", "3");
  });
  await expect(
    page.getByRole("region", { name: "研究与写信进度" }),
  ).toBeVisible();
  await expect(page.locator(".generation-drawer")).toHaveCount(0);
  if ((await page.locator(".generation-progress").boundingBox())!.height > 100)
    throw new Error("Collapsed task summary is too tall");
  const barBox = await page.locator(".generation-progress").boundingBox();
  const workspaceBox = await page.locator(".content-workspace").boundingBox();
  if (
    !barBox ||
    !workspaceBox ||
    Math.abs(barBox.x - workspaceBox.x) > 1 ||
    Math.abs(barBox.width - workspaceBox.width) > 1
  )
    throw new Error("Progress bar and customer workspace are misaligned");
  if (process.env.INTELMAIL_RESEARCH_LAYOUT_SCREENSHOT)
    await page.screenshot({
      path: process.env.INTELMAIL_RESEARCH_LAYOUT_SCREENSHOT,
    });
  await page.getByRole("button", { name: "查看进度", exact: true }).click();
  await expect(
    page.locator(".generation-active-section .generation-task"),
  ).toHaveCount(5);
  await expect(
    page.locator(".generation-pending-section .generation-task"),
  ).toHaveCount(7);
  await expect(page.locator(".generation-pending-section")).toContainText(
    "等待处理 · 7 位",
  );
  await expect(page.locator(".generation-pending-section")).toContainText(
    "待处理客户 6",
  );
  await expect(
    page.locator(".generation-task").filter({ hasText: "Acme" }),
  ).toContainText("读取公开网页");
  await instance.evaluate(() => {
    const tracker = (globalThis as any).__progressFixture;
    tracker.update("fetching", "网站读取失败，将基于已有资料继续", "fixture");
    tracker.update(
      "drafting",
      "正在调用测试模型分析与撰写；等待 AI 返回结果",
      "fixture",
    );
  });
  await expect(
    page.locator(".generation-task").filter({ hasText: "Acme" }),
  ).toContainText("AI 分析与撰写");
  await expect(page.locator(".generation-task-detail")).toHaveCount(0);
  await page.getByRole("button", { name: "显示处理详情", exact: true }).click();
  await expect(page.locator(".generation-task-detail").first()).toContainText(
    "等待 AI 返回结果",
  );
  await page.getByRole("button", { name: "收起处理详情", exact: true }).click();
  await page.getByRole("tab", { name: "客户任务", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: /执行记录/ })).toBeFocused();
  await expect(page.getByRole("tab", { name: /执行记录/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.locator(".generation-event-log")).toContainText(
    "网站读取失败",
  );
  if (process.env.INTELMAIL_PROGRESS_SCREENSHOT) {
    await page.waitForTimeout(220);
    await page.screenshot({
      path: process.env.INTELMAIL_PROGRESS_SCREENSHOT.replace(
        /\.png$/,
        "-log.png",
      ),
    });
  }
  await page.getByRole("tab", { name: "客户任务", exact: true }).click();
  if (process.env.INTELMAIL_PROGRESS_SCREENSHOT) {
    await page.waitForTimeout(220);
    await page.screenshot({ path: process.env.INTELMAIL_PROGRESS_SCREENSHOT });
    await page.setViewportSize({ width: 800, height: 900 });
    await page.waitForTimeout(220);
    await page.screenshot({
      path: process.env.INTELMAIL_PROGRESS_SCREENSHOT.replace(
        /\.png$/,
        "-narrow.png",
      ),
    });
    if (
      await page
        .locator(".generation-progress")
        .evaluate((el) => el.scrollWidth > el.clientWidth)
    )
      throw new Error("Progress panel overflows");
    if (
      await page
        .locator(".generation-drawer")
        .evaluate((el) => el.scrollWidth > el.clientWidth)
    )
      throw new Error("Progress drawer overflows");
    await page.setViewportSize({ width: 1440, height: 930 });
  }
  await page.getByRole("button", { name: "Big Fish", exact: true }).focus();
  await instance.evaluate(() => {
    const tracker = (globalThis as any).__progressFixture;
    tracker.result(true, "已保存待审批草稿", false, "4");
    tracker.result(true, "已保存待审批草稿", false, "5");
  });
  await expect(
    page.locator(".generation-active-section .generation-task"),
  ).toHaveCount(3);
  await expect(page.locator(".generation-recent .generation-task")).toHaveCount(
    2,
  );
  if (process.env.INTELMAIL_PROGRESS_SCREENSHOT) {
    await page.waitForTimeout(220);
    await page.screenshot({
      path: process.env.INTELMAIL_PROGRESS_SCREENSHOT.replace(
        /\.png$/,
        "-mixed.png",
      ),
    });
  }
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "关闭弹窗", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".generation-drawer")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "查看进度", exact: true }),
  ).toBeFocused();
  await instance.evaluate(() => {
    const tracker = (globalThis as any).__progressFixture;
    tracker.update("saving", "正在保存草稿", "fixture");
    tracker.result(true, "Saved", false, "fixture");
    tracker.result(false, "模型响应失败", false, "2");
    tracker.result(false, "客户已禁止联系", true, "3");
    tracker.result(true, "已保存待审批草稿", false, "4");
    tracker.result(true, "已保存待审批草稿", false, "5");
    tracker.finish("任务结束，剩余 7 位未处理");
    delete (globalThis as any).__progressFixture;
  });
  await expect(page.locator(".generation-progress-title")).toContainText(
    "失败或跳过 2",
  );
  await expect(page.locator(".generation-progress-title")).toContainText(
    "成功 3",
  );
  await page.getByRole("button", { name: "关闭生成进度", exact: true }).click();
  await expect(page.locator(".generation-progress")).toHaveCount(0);
  console.log(
    "Generation progress passed: real tracker IPC events, fallback log, active step, batch counters, collapse and close",
  );
  await page.getByRole("button", { name: "邮箱", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "邮箱连接", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "使用 Codex Gmail 插件连接",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("QQ 邮箱接入说明", { exact: true }),
  ).toBeVisible();
  await page.getByText("QQ 邮箱接入说明", { exact: true }).click();
  await expect(page.locator('a[href="https://mail.qq.com/"]')).toBeVisible();
  await expect(
    page.getByRole("button", { name: "导入连接配置", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "在系统浏览器连接 Gmail", exact: true }),
  ).toHaveCount(0);
  const gmailStatus = await page.evaluate(() =>
    (window as any).intelmail.getGmail(),
  );
  if (gmailStatus.provider !== "codex" || gmailStatus.connected)
    throw new Error(
      "Only Codex Gmail should be exposed; no unsolicited connection",
    );
  console.log(
    "Gmail desktop passed: Codex and QQ entry; retired Google API controls absent",
  );
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(
    page.getByRole("tab", { name: "QQ 邮箱", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "Codex Gmail", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "Google Gmail API", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "登录配置", exact: true }).click();
  await page.getByRole("textbox", { name: "搜索供应商" }).fill("DeepSeek");
  const providerRow = page
    .locator(".auth-provider")
    .filter({ hasText: "DeepSeek" });
  await providerRow
    .getByRole("button", { name: "API Key", exact: true })
    .click();
  const keyInput = page.locator(".login-prompt-form input");
  await expect(keyInput).toHaveAttribute("type", "password");
  await keyInput.fill("test-only-intelmail-credential-1234");
  await page
    .locator(".login-prompt-form")
    .getByRole("button", { name: "继续", exact: true })
    .click();
  await expect(providerRow.getByText("已配置", { exact: true })).toBeVisible();
  const auth = await page.evaluate(() => (window as any).intelmail.getAuth());
  if (JSON.stringify(auth).includes("test-only-intelmail-credential-1234"))
    throw new Error("Auth IPC exposed a secret");
  if (!auth.providers.find((p: any) => p.id === "deepseek")?.configured)
    throw new Error("API key was not saved");
  if (process.env.INTELMAIL_AUTH_SCREENSHOT) {
    await page.getByRole("textbox", { name: "搜索供应商" }).fill("");
    await page.screenshot({ path: process.env.INTELMAIL_AUTH_SCREENSHOT });
  }
  await page.getByRole("button", { name: "关闭弹窗", exact: true }).click();
  console.log(
    "Desktop auth passed: SDK prompt, masked status, encrypted credentials, no settings-form submission",
  );
  const providerSelect = page.getByRole("combobox", {
    name: "模型服务商",
    exact: true,
  });
  await expect(providerSelect).toContainText("DeepSeek");
  await providerSelect.click();
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Escape");
  // Balance has its own demo guard, so restore the sample workspace for this check.
  await instance.evaluate(({ app, BrowserWindow }) => {
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const { join } = process.getBuiltinModule("node:path");
    const db = new DatabaseSync(
      join(app.getPath("userData"), "intelmail.sqlite"),
    );
    const row = db.prepare("SELECT value FROM state WHERE id=1").get() as any;
    const state = JSON.parse(row.value);
    state.demo = true;
    db.prepare("UPDATE state SET value=? WHERE id=1").run(
      JSON.stringify(state),
    );
    db.close();
    BrowserWindow.getAllWindows()[0].webContents.send("changed");
  });
  await expect(page.locator(".model-balance")).toContainText(
    "示例空间不查询余额",
  );
  const previewBalance = await page.evaluate(() =>
    (window as any).intelmail.getProviderBalance("deepseek"),
  );
  if (
    previewBalance.status !== "preview" ||
    JSON.stringify(previewBalance).includes("test-only-intelmail")
  )
    throw new Error("Balance IPC exposed secrets or queried a demo account");
  await instance.evaluate(
    ({ ipcMain }, accountId: string) => {
      (globalThis as any).__balanceFixture = { calls: 0, fail: false };
      ipcMain.removeHandler("auth:balance");
      ipcMain.handle("auth:balance", async (_event, request) => {
        const fixture = (globalThis as any).__balanceFixture;
        fixture.calls++;
        if (request.providerId !== "deepseek")
          throw new Error("Wrong provider balance requested");
        if (fixture.calls > 1 && request.refresh !== true)
          throw new Error("Manual refresh was not forwarded");
        return {
          providerId: "deepseek",
          accountId,
          checkedAt: Date.now(),
          ...(fixture.fail
            ? { status: "error", message: "测试余额接口暂不可用" }
            : {
                status: "ok",
                amounts: [{ currency: "CNY", amount: "12.34" }],
              }),
        };
      });
    },
    auth.providers
      .find((p: any) => p.id === "deepseek")
      .accounts.find((a: any) => a.active).id,
  );
  await page.getByRole("button", { name: "客户", exact: true }).click();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.locator(".model-balance-value")).toHaveText("余额 ¥12.34");
  await page.getByRole("button", { name: "刷新厂商余额", exact: true }).click();
  await expect
    .poll(() =>
      instance!.evaluate(() => (globalThis as any).__balanceFixture.calls),
    )
    .toBe(2);
  await instance.evaluate(() => {
    (globalThis as any).__balanceFixture.fail = true;
  });
  await page.getByRole("button", { name: "刷新厂商余额", exact: true }).click();
  await expect(page.locator(".model-balance-value")).toHaveText(
    "测试余额接口暂不可用",
  );
  await expect(page.locator(".model-balance")).not.toContainText("¥12.34");
  await instance.evaluate(() => {
    (globalThis as any).__balanceFixture.fail = false;
  });
  await page.getByRole("button", { name: "刷新厂商余额", exact: true }).click();
  await expect(page.locator(".model-balance-value")).toHaveText("余额 ¥12.34");
  if (process.env.INTELMAIL_BALANCE_SCREENSHOT) {
    await page.screenshot({ path: process.env.INTELMAIL_BALANCE_SCREENSHOT });
    await page.setViewportSize({ width: 800, height: 900 });
    await page.screenshot({
      path: process.env.INTELMAIL_BALANCE_SCREENSHOT.replace(
        /\.png$/,
        "-narrow.png",
      ),
    });
    if (
      await page
        .locator(".model-settings")
        .evaluate((el) => el.scrollWidth > el.clientWidth)
    )
      throw new Error("Balance summary overflows model settings");
    await page.setViewportSize({ width: 1440, height: 930 });
  }
  console.log(
    "Provider balance passed: no demo network access, amount display, manual refresh, error without fake/old money, retry",
  );
  const expectedModels = auth.models.filter(
    (model: any) => model.provider === "deepseek",
  );
  if (expectedModels.length < 2)
    throw new Error("Fixture requires multiple catalog models");
  const modelSelect = page.getByRole("combobox", {
    name: "模型 ID",
    exact: true,
  });
  await modelSelect.click();
  const list = page.getByRole("listbox", { name: "可用模型" });
  await expect(list.getByRole("option")).toHaveCount(expectedModels.length);
  if (process.env.INTELMAIL_MODEL_PICKER_SCREENSHOT)
    await page.screenshot({
      path: process.env.INTELMAIL_MODEL_PICKER_SCREENSHOT,
    });
  const lastModel = expectedModels.at(-1);
  const modelSearch = page.getByRole("combobox", {
    name: "搜索模型",
    exact: true,
  });
  await modelSearch.fill(lastModel.id);
  await expect(
    list.getByRole("option").filter({ hasText: lastModel.id }),
  ).toBeVisible();
  await modelSearch.fill("");
  await expect(list.getByRole("option")).toHaveCount(expectedModels.length);
  await list.getByRole("option").last().click();
  await expect(page.locator('input[name="model"]')).toHaveValue(lastModel.id);
  await modelSelect.click();
  await expect(list.getByRole("option")).toHaveCount(expectedModels.length);
  await modelSearch.press("Escape");
  await expect(modelSelect).toBeFocused();
  const concurrency = page.getByRole("combobox", {
    name: "同时分析客户数",
    exact: true,
  });
  await concurrency.click();
  await page.getByRole("option", { name: "5 个智能体", exact: true }).click();
  await expect(concurrency).toContainText("5 个智能体");
  if (process.env.INTELMAIL_ANALYSIS_SETTINGS_SCREENSHOT)
    await page.screenshot({
      path: process.env.INTELMAIL_ANALYSIS_SETTINGS_SCREENSHOT,
    });
  await page.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => (window as any).intelmail.getState()))
          .settings.generationConcurrency,
    )
    .toBe(5);
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => (window as any).intelmail.getState()))
          .settings.model,
    )
    .toBe(lastModel.id);
  // QQ connect needs a real mailbox; stub only its transport for this run.
  await instance.evaluate(async ({ app }) => {
    const { join } = process.getBuiltinModule("node:path");
    const { createRequire } = process.getBuiltinModule("node:module");
    const require = createRequire(join(app.getAppPath(), "package.json"));
    const { QQMailService } = require(
      join(app.getAppPath(), "dist-electron/electron/qq-mail.js"),
    );
    QQMailService.prototype.connect = async () => undefined;
    QQMailService.prototype.disconnect = () => undefined;
  });
  await page.getByRole("tab", { name: "QQ 邮箱", exact: true }).click();
  for (const address of ["alice@example.com", "bob@example.com"]) {
    await page
      .getByRole("button", { name: /^添加(第一个)?账户$/ })
      .first()
      .click();
    await page
      .getByRole("textbox", { name: "邮箱账号", exact: true })
      .fill(address);
    await page
      .getByLabel("密码 / 授权码", { exact: true })
      .fill("test-only-smtp-secret-not-real");
    await page
      .getByRole("button", { name: "保存并使用此账户", exact: true })
      .click();
    await expect(page.locator(".mail-account-editor")).toHaveCount(0);
    await expect(
      page
        .locator(".mail-account-list .mail-connection-row")
        .filter({ hasText: address })
        .getByText("当前账号", { exact: true }),
    ).toBeVisible();
  }
  await expect(
    page.locator(".mail-account-list .mail-connection-row"),
  ).toHaveCount(2);
  await page
    .locator(".mail-account-list .mail-connection-row")
    .filter({ hasText: "alice@example.com" })
    .getByRole("button", { name: "切换使用", exact: true })
    .click();
  await expect(
    page
      .locator(".mail-account-list .mail-connection-row")
      .filter({ hasText: "alice@example.com" })
      .getByText("当前账号", { exact: true }),
  ).toBeVisible();
  const accountsState = await page.evaluate(() =>
    (window as any).intelmail.getState(),
  );
  if (
    accountsState.settings.mailAccounts.length !== 2 ||
    !accountsState.queuePaused ||
    JSON.stringify(accountsState).includes("test-only-smtp-secret")
  )
    throw new Error("Account isolation failed");
  await page
    .locator(".mail-account-list .mail-connection-row")
    .filter({ hasText: "alice@example.com" })
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  await expect(page.getByLabel("密码 / 授权码", { exact: true })).toHaveValue(
    "",
  );
  await page.getByRole("button", { name: "返回账户列表", exact: true }).click();
  await page.getByRole("tab", { name: "Codex Gmail", exact: true }).click();
  await expect(
    page.locator(".mail-account-list .mail-connection-row"),
  ).toHaveCount(0);
  if (process.env.INTELMAIL_SETTINGS_SCREENSHOT) {
    await page.screenshot({ path: process.env.INTELMAIL_SETTINGS_SCREENSHOT });
    await page.setViewportSize({ width: 800, height: 900 });
    await page.screenshot({
      path: process.env.INTELMAIL_SETTINGS_SCREENSHOT.replace(
        /\.png$/,
        "-narrow.png",
      ),
    });
    const overflow = await page
      .locator(".settings-page")
      .evaluate((el) => el.scrollWidth > el.clientWidth);
    if (overflow) throw new Error("Settings overflow at narrow width");
    await page.setViewportSize({ width: 1440, height: 930 });
  }
  console.log(
    "Mail accounts passed: separate provider tabs, multiple encrypted credentials, switch, cleared editor, paused queue",
  );
  console.log(
    "Model selection passed: connected providers only, complete catalog, search, select, reopen, keyboard and save",
  );
  // Patch only the test process transport; exercise real Codex service + IPC without a real account or child process.
  await instance.evaluate(async ({ app, Notification }) => {
    const { join } = process.getBuiltinModule("node:path");
    const { createRequire } = process.getBuiltinModule("node:module");
    const require = createRequire(join(app.getAppPath(), "package.json"));
    const { CodexGmailService } = require(
      join(app.getAppPath(), "dist-electron/electron/codex-gmail.js"),
    );
    const { MailboxSync } = require(
      join(app.getAppPath(), "dist-electron/electron/mailbox-sync.js"),
    );
    const { Mailer } = require(
      join(app.getAppPath(), "dist-electron/electron/mailer.js"),
    );
    const originalDraftSend = Mailer.prototype.sendDraft;
    Mailer.prototype.sendDraft = function (id: string, version: number) {
      this.nextAt = 0;
      return originalDraftSend.call(this, id, version);
    };
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const fixtureDb = new DatabaseSync(
      join(app.getPath("userData"), "intelmail.sqlite"),
    );
    const fixtureState = JSON.parse(
      (fixtureDb.prepare("SELECT value FROM state WHERE id=1").get() as any)
        .value,
    );
    fixtureState.demo = false;
    fixtureDb
      .prepare("UPDATE state SET value=? WHERE id=1")
      .run(JSON.stringify(fixtureState));
    fixtureDb.close();
    const originalRefresh = MailboxSync.prototype.refresh;
    MailboxSync.prototype.refresh = function () {
      this.pollMs = 200;
      return originalRefresh.call(this);
    };
    const originalNotificationShow = Notification.prototype.show;
    Notification.prototype.show = function () {
      (globalThis as any).__fixtureNotificationCount =
        ((globalThis as any).__fixtureNotificationCount || 0) + 1;
    };
    (globalThis as any).__mailFixture = {
      unread: { fixture001: true, fixture002: true, fixture003: true },
      newMail: false,
      secondNew: false,
      sent: [] as any[],
      reads: 0,
      bodyReads: [] as string[],
    };
    const fixture = (globalThis as any).__mailFixture;
    const prototype = CodexGmailService.prototype;
    const originalConnect = prototype.connect,
      originalStatus = prototype.status;
    (globalThis as any).__restoreCodexFixture = () => {
      prototype.connect = originalConnect;
      prototype.status = originalStatus;
      MailboxSync.prototype.refresh = originalRefresh;
      Mailer.prototype.sendDraft = originalDraftSend;
      Notification.prototype.show = originalNotificationShow;
      delete (globalThis as any).__mailFixture;
      delete (globalThis as any).__fixtureNotificationCount;
    };
    prototype.status = function () {
      return { ...originalStatus.call(this), codexAvailable: true };
    };
    prototype.connect = async function () {
      this.executable = "test-only-never-executed-codex.exe";
      this.discover = async () => "test-only-never-executed-codex.exe";
      this.factory = () => ({
        close() {},
        async request(method: string, params: any) {
          if (method === "initialize") return {};
          if (method === "app/installed")
            return {
              apps: [
                {
                  id: "connector_2128aebfecb84f64a069897515042a44",
                  enabled: true,
                  callable: true,
                },
              ],
            };
          if (method === "app/read")
            return {
              apps: [
                {
                  id: "connector_2128aebfecb84f64a069897515042a44",
                  toolSummaries: [
                    "get_profile",
                    "search_emails",
                    "read_email",
                    "send_email",
                    "batch_modify_email",
                  ].map((name) => ({
                    name,
                    isEnabled: true,
                    isReadOnly: !["send_email", "batch_modify_email"].includes(
                      name,
                    ),
                  })),
                },
              ],
            };
          if (method === "thread/start")
            return { thread: { id: "fixture-read-thread" } };
          if (method === "mcpServer/tool/call") {
            if (params.tool === "gmail.get_profile")
              return { structuredContent: { email: "fixture@example.com" } };
            if (params.tool === "gmail.search_emails")
              return {
                structuredContent: {
                  emails: [
                    {
                      id: "fixture001",
                      from_: "Fixture <sender@example.com>",
                      subject: "Gmail fixture " + "长主题 ".repeat(15),
                      snippet: "测试收件预览",
                      labels: fixture.unread.fixture001
                        ? ["INBOX", "UNREAD"]
                        : ["INBOX"],
                      email_ts: "2025-11-10",
                    },
                    ...(fixture.newMail
                      ? [
                          {
                            id: "fixture002",
                            from_: "New Sender <new@example.com>",
                            subject: "新邮件自动同步测试",
                            snippet: "这是新邮件",
                            labels: fixture.unread.fixture002
                              ? ["INBOX", "UNREAD"]
                              : ["INBOX"],
                            email_ts: "2025-11-11",
                          },
                        ]
                      : []),
                    ...(fixture.secondNew
                      ? [
                          {
                            id: "fixture003",
                            from_: "Background Sender <background@example.com>",
                            subject: "后台同步测试",
                            snippet: "切换页面后也会同步",
                            labels: fixture.unread.fixture003
                              ? ["INBOX", "UNREAD"]
                              : ["INBOX"],
                            email_ts: "2025-11-12",
                          },
                        ]
                      : []),
                  ].reverse(),
                },
              };
            if (params.tool === "gmail.read_email") {
              fixture.reads++;
              if (params.arguments.format === "full")
                fixture.bodyReads.push(params.arguments.message_id);
            }
            if (params.tool === "gmail.read_email")
              return {
                structuredContent: {
                  id: params.arguments.message_id,
                  label_ids: fixture.unread[params.arguments.message_id]
                    ? ["INBOX", "UNREAD"]
                    : ["INBOX"],
                  payload: {
                    mime_type: "text/html",
                    headers: [
                      { name: "From", value: "Fixture <sender@example.com>" },
                      {
                        name: "Subject",
                        value: "Gmail fixture " + "长主题 ".repeat(15),
                      },
                    ],
                    body: {
                      content:
                        '<script>alert(1)</script><p>安全正文</p><img src="https://tracker.invalid/pixel">' +
                        "<p>正文内容</p>".repeat(100),
                    },
                  },
                },
              };
          }
          if (
            method === "mcpServer/tool/call" &&
            params.tool === "gmail.batch_modify_email"
          ) {
            for (const id of params.arguments.message_ids)
              fixture.unread[id] =
                params.arguments.add_labels.includes("UNREAD");
            return { structuredContent: { success: true } };
          }
          if (
            method === "mcpServer/tool/call" &&
            params.tool === "gmail.send_email"
          ) {
            fixture.sent.push(structuredClone(params.arguments));
            return {
              structuredContent: {
                id: "fake-sent-" + fixture.sent.length,
                thread_id: "fake-thread",
              },
            };
          }
          throw new Error(
            "Unexpected fixture call; no real Gmail connection is allowed",
          );
        },
      });
      return originalConnect.call(this);
    };
  });
  try {
    await page
      .getByRole("button", { name: "邮箱", exact: true })
      .first()
      .click();
    // The connect handshake is asynchronous; retry the click until the profile lands.
    await expect
      .poll(
        async () => {
          if (
            await page
              .getByText("fixture@example.com", { exact: true })
              .isVisible()
              .catch(() => false)
          )
            return true;
          const connect = page
            .getByRole("button", {
              name: /^(使用 Codex Gmail 插件连接|切换到 Codex Gmail)$/,
            })
            .first();
          if (await connect.isEnabled().catch(() => false))
            await connect.click({ timeout: 2000 }).catch(() => undefined);
          return false;
        },
        { timeout: 30000, intervals: [1000] },
      )
      .toBe(true);
    const connectedState = await page.evaluate(() =>
      (window as any).intelmail.getState(),
    );
    if (
      connectedState.settings.mailTransport !== "codex-gmail" ||
      !connectedState.queuePaused
    )
      throw new Error(
        "Codex connection did not select its channel and pause queue",
      );
    // The toolbar keeps only selection, read-state and refresh actions.
    await expect(
      page.getByRole("button", { name: "草稿与发件", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "邮箱连接设置", exact: true }),
    ).toHaveCount(0);

    await page.getByRole("button", { name: "刷新收件箱", exact: true }).click();
    const toolbar = await page.evaluate(() => {
      const header = document
        .querySelector(".gmail-header")!
        .getBoundingClientRect();
      const buttons = [
        ...document.querySelectorAll<HTMLElement>(
          ".gmail-header-actions > button",
        ),
      ].map((button) => button.getBoundingClientRect());
      return {
        headerTop: header.top,
        headerHeight: header.height,
        firstTop: Math.min(...buttons.map((box) => box.top)),
        lastBottom: Math.max(...buttons.map((box) => box.bottom)),
      };
    });
    // The toolbar must clear Electron's 32px window-controls strip.
    if (toolbar.headerTop < 34 || toolbar.firstTop < 34)
      throw new Error(
        "Gmail toolbar sits inside the window-controls strip: " +
          JSON.stringify(toolbar),
      );
    if (toolbar.lastBottom > toolbar.headerTop + toolbar.headerHeight + 1)
      throw new Error(
        "Gmail toolbar overflows its header: " + JSON.stringify(toolbar),
      );
    await expect(page.locator(".gmail-row")).toHaveCount(1);
    await expect(page.locator(".gmail-row-avatar")).toHaveText([
      /^[A-Za-z0-9]{1,3}$/,
    ]);
    await expect(page.locator(".gmail-row-select")).toHaveCount(0);
    await page.getByRole("button", { name: "批量选择", exact: true }).click();
    await expect(page.locator(".gmail-row-select")).toHaveCount(1);
    await page.locator(".gmail-row").click();
    await expect(
      page.locator(".gmail-row .gmail-check.is-checked"),
    ).toHaveCount(1);
    await expect(page.locator(".gmail-reader-tools")).toBeVisible();
    // Codex Gmail cannot delete, so the bulk action is shown but disabled.
    const bulkDelete = page
      .locator(".gmail-bulk-bar")
      .getByRole("button", { name: "批量删除" });
    await expect(bulkDelete).toBeVisible();
    await expect(bulkDelete).toBeDisabled();
    await page.getByRole("button", { name: "完成", exact: true }).click();
    await expect(page.locator(".gmail-row-select")).toHaveCount(0);
    await page.route("https://tracker.invalid/pixel", (route) =>
      route.fulfill({
        contentType: "image/png",
        body: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aCGUAAAAASUVORK5CYII=",
          "base64",
        ),
      }),
    );
    await page.locator(".gmail-row").click();
    await expect(
      page.frameLocator(".gmail-message-frame").locator("body"),
    ).toContainText("安全正文");
    await expect(
      page.locator(".gmail-reader img,.gmail-reader script"),
    ).toHaveCount(0);
    const mailFrame = page.frameLocator(".gmail-message-frame");
    await expect(mailFrame.locator("script")).toHaveCount(0);
    await expect
      .poll(() =>
        mailFrame
          .locator('img[src="https://tracker.invalid/pixel"]')
          .evaluate((image: HTMLImageElement) => image.naturalWidth),
      )
      .toBe(1);
    await expect(
      page.getByRole("button", { name: "显示邮件图片" }),
    ).toHaveCount(0);
    const mailFrameHeight = await page
      .locator(".gmail-message-frame")
      .evaluate((el) => el.getBoundingClientRect().height);
    if (!(mailFrameHeight > 600))
      throw new Error(
        "Mail frame did not grow with its content: " + mailFrameHeight,
      );
    // Translation keeps the original one click away.
    await instance.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler("reply:translate");
      ipcMain.handle("reply:translate", async () => ({
        subject: "中文主题",
        body: "中文译文正文",
      }));
    });
    await page.getByRole("button", { name: "翻译成中文", exact: true }).click();
    await expect(page.locator(".gmail-translation-text")).toContainText(
      "中文译文正文",
    );
    await expect(page.locator(".gmail-message-content h2")).toHaveText(
      "中文主题",
    );
    await page.getByRole("button", { name: "查看原文", exact: true }).click();
    await expect(
      page.frameLocator(".gmail-message-frame").locator("body"),
    ).toContainText("安全正文");
    await expect(page.locator(".gmail-translation-text")).toHaveCount(0);
    await page.getByRole("button", { name: "查看译文", exact: true }).click();
    await expect(page.locator(".gmail-translation-text")).toContainText(
      "中文译文正文",
    );
    await page.getByRole("button", { name: "查看原文", exact: true }).click();
    // The mail body scrolls with the reader (no nested scroll bar) while the
    // tools bar stays pinned at the top of the pane.
    // The frame remounts when switching translation views, so give it a moment
    // to measure the mail before asserting on its scroll range.
    await page.waitForFunction(
      () => {
        const frame = document.querySelector(
          ".gmail-message-frame",
        ) as HTMLIFrameElement | null;
        const root = frame?.contentDocument?.documentElement;
        return !!root && Math.round(frame.getBoundingClientRect().height) > 600;
      },
      undefined,
      { timeout: 5000 },
    );
    const frameRange = await page.evaluate(() => {
      const frame = document.querySelector(
        ".gmail-message-frame",
      ) as HTMLIFrameElement | null;
      const root = frame?.contentDocument?.documentElement;
      return root ? root.scrollHeight - root.clientHeight : -1;
    });
    if (frameRange !== 0)
      throw new Error("Mail body scrolls inside its own frame: " + frameRange);
    const toolsTop = () =>
      page
        .locator(".gmail-reader-tools")
        .evaluate((el) => Math.round(el.getBoundingClientRect().top));
    const toolsBefore = await toolsTop();
    await page.mouse.move(900, 640);
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(300);
    const toolsAfter = await toolsTop();
    if (Math.abs(toolsAfter - toolsBefore) > 2)
      throw new Error(
        `Reader toolbar did not stay pinned while the mail scrolled: ${toolsBefore} -> ${toolsAfter}`,
      );
    if (
      !(await page
        .locator(".gmail-reader-scroll")
        .evaluate((el) => (el as HTMLElement).scrollTop > 100))
    )
      throw new Error("Reader did not scroll under the pinned toolbar");
    await page.evaluate(() => {
      const reader = document.querySelector(
        ".gmail-reader-scroll",
      ) as HTMLElement;
      reader.scrollTop = 0;
    });
    await expect(
      page.locator(".gmail-reader-tools .gmail-read-badge"),
    ).toHaveText("已读");
    await page.getByRole("button", { name: "标为未读", exact: true }).click();
    await expect(page.locator(".gmail-row .gmail-read-badge")).toHaveText(
      "未读",
    );
    await page.getByRole("tab", { name: /未读/ }).click();
    await expect(page.locator(".gmail-row")).toHaveCount(1);
    await page.getByRole("tab", { name: /全部/ }).click();
    await page.getByRole("button", { name: "标为已读", exact: true }).click();
    await expect(page.locator(".gmail-row .gmail-read-badge")).toHaveText(
      "已读",
    );
    const originalSubject = await page
      .locator(".gmail-reader h2")
      .textContent();
    await instance.evaluate(() => {
      (globalThis as any).__mailFixture.newMail = true;
    });
    await expect(page.locator(".gmail-row")).toHaveCount(2);
    await expect(page.locator(".gmail-new-mail")).toContainText("1");
    await expect(page.locator(".gmail-reader h2")).toHaveText(originalSubject!);
    await expect(page.locator(".topbar")).toHaveCount(0);
    await page
      .getByRole("button", { name: "关闭新邮件提示", exact: true })
      .click();
    await expect(page.locator(".gmail-new-mail")).toHaveCount(0);
    if (process.env.INTELMAIL_GMAIL_SCREENSHOT)
      await page.screenshot({ path: process.env.INTELMAIL_GMAIL_SCREENSHOT });
    await page.setViewportSize({ width: 820, height: 760 });
    await expect(
      page.getByRole("button", { name: "返回列表", exact: true }),
    ).toBeVisible();
    if (
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      )
    )
      throw new Error("Narrow Gmail view overflows horizontally");

    if (process.env.INTELMAIL_GMAIL_NARROW_SCREENSHOT)
      await page.screenshot({
        path: process.env.INTELMAIL_GMAIL_NARROW_SCREENSHOT,
      });
    await page.getByRole("button", { name: "返回列表", exact: true }).click();
    await expect(page.locator(".gmail-list")).toBeVisible();
    await page.getByRole("button", { name: "客户", exact: true }).click();
    await instance.evaluate(() => {
      (globalThis as any).__mailFixture.secondNew = true;
    });
    await page.getByRole("button", { name: /^邮箱/ }).click();
    await expect(page.locator(".gmail-row")).toHaveCount(3);
    await expect(page.locator(".gmail-new-mail")).toContainText("1");
    await page.getByRole("button", { name: "写邮件", exact: true }).click();
    await page
      .getByRole("textbox", { name: "收件邮箱", exact: true })
      .fill("recipient@example.com");
    await page
      .getByRole("textbox", { name: "邮件主题（手动）", exact: true })
      .fill("Manual desktop draft");
    await page
      .getByRole("textbox", { name: "邮件正文（手动）", exact: true })
      .fill("Initial draft body");
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await expect(
      page.getByText("草稿已保存到本机", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("textbox", { name: "邮件主题（手动）", exact: true })
      .fill("Edited desktop draft");
    await page
      .getByRole("textbox", { name: "邮件正文（手动）", exact: true })
      .fill("Edited body");
    if (process.env.INTELMAIL_COMPOSER_SCREENSHOT) {
      await page.waitForTimeout(300);
      await page.screenshot({
        path: process.env.INTELMAIL_COMPOSER_SCREENSHOT,
      });
    }
    // Hand-written mail is sent directly; only AI drafts need approval.
    await page
      .locator(".mail-compose-dialog")
      .getByRole("button", { name: "发送", exact: true })
      .click();
    await expect(page.locator(".mail-compose-result")).toContainText("已发送");
    await page.getByRole("button", { name: "关闭记录", exact: true }).click();
    const backToList = page.getByRole("button", {
      name: "返回列表",
      exact: true,
    });
    if (await backToList.isVisible()) await backToList.click();
    const fixtureRow = page
      .locator(".gmail-row")
      .filter({ hasText: "Gmail fixture" });
    await fixtureRow.scrollIntoViewIfNeeded();
    await fixtureRow.click({ force: true });
    await expect(
      page.frameLocator(".gmail-message-frame").locator("body"),
    ).toContainText("安全正文");
    const mailBodyReads = await instance.evaluate(
      () => (globalThis as any).__mailFixture.bodyReads as string[],
    );
    if (mailBodyReads.length !== 1)
      throw new Error(
        "Reopening a read mail loaded the body again: " +
          JSON.stringify(mailBodyReads),
      );
    await page.getByRole("button", { name: "回复", exact: true }).click();
    await expect(
      page.getByRole("textbox", { name: "收件邮箱", exact: true }),
    ).toHaveValue("sender@example.com");
    await expect(
      page.getByRole("textbox", { name: "收件邮箱", exact: true }),
    ).toHaveAttribute("readonly", "");
    await page
      .getByRole("textbox", { name: "邮件正文（手动）", exact: true })
      .fill("Only the direct reply body");
    await page
      .locator(".mail-compose-dialog")
      .getByRole("button", { name: "发送", exact: true })
      .click();
    await expect(page.locator(".mail-compose-result")).toContainText("已发送");
    await page.getByRole("button", { name: "关闭记录", exact: true }).click();
    const fakeSent = await instance.evaluate(
      () => (globalThis as any).__mailFixture.sent,
    );
    if (
      fakeSent.length !== 2 ||
      fakeSent[0].to !== "recipient@example.com" ||
      fakeSent[0].payload.body.content !== "Edited body" ||
      fakeSent[1].reply_message_id !== "fixture001" ||
      fakeSent[1].payload.body.content !== "Only the direct reply body" ||
      fakeSent.some((mail: any) => mail.cc || mail.bcc)
    )
      throw new Error(
        "Manual compose/reply arguments did not match the editor contents",
      );
    const localDrafts = await page.evaluate(() =>
      (window as any).intelmail.getMailDrafts(),
    );
    if (
      localDrafts.length !== 2 ||
      localDrafts.some((d: any) => d.status !== "sent")
    )
      throw new Error("Manual send records missing");
    console.log(
      "Manual mail passed: saved draft, direct send without an approval step, threaded reply and local records; no real email sent",
    );
    await page.evaluate(() =>
      (window as any).intelmail.gmailAction({ type: "disconnect" }),
    );
    console.log(
      "Codex Gmail passed: compact reader, background auto-sync, new-mail banner, real IPC read/unread labels, stable reading, filtering, inert text, narrow layout, disconnect",
    );
    // 发送中心: live daily quota and next-send countdown come from the mailer.
    await page.getByRole("button", { name: "发送中心", exact: true }).click();
    await expect(page.locator(".queue-summary")).toBeVisible();
    const queueStatus = await page.evaluate(() =>
      (window as any).intelmail.getMailQueue(),
    );
    if (
      !(queueStatus.dailyLimit > 0) ||
      typeof queueStatus.dailySent !== "number"
    )
      throw new Error(
        "Queue status payload is incomplete: " + JSON.stringify(queueStatus),
      );
    await expect(page.locator(".queue-daily-count")).toContainText(
      `/${queueStatus.dailyLimit}`,
    );
    await expect(page.locator(".queue-next-label")).toHaveText(
      /下一封邮件|正在发送邮件…|排队|暂无排队邮件|即将发送|队列已暂停/u,
    );
    console.log(
      "Send center passed: daily quota meter and next-send countdown states",
    );
  } finally {
    await instance.evaluate(() => {
      (globalThis as any).__restoreCodexFixture();
      delete (globalThis as any).__restoreCodexFixture;
    });
  }
  // Seed retired values in this temporary profile, then verify migration on restart.
  await instance.evaluate(async ({ app, safeStorage }) => {
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const { join } = process.getBuiltinModule("node:path");
    const db = new DatabaseSync(
      join(app.getPath("userData"), "intelmail.sqlite"),
    );
    const statement = db.prepare(
      "INSERT INTO secrets(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
    );
    statement.run(
      "gmail:tokens",
      safeStorage.encryptString(
        JSON.stringify({
          access_token: "test-only-gmail-access",
          refresh_token: "test-only-gmail-refresh",
          expires: Date.now() + 3600000,
        }),
      ),
    );
    statement.run(
      "gmail:account",
      safeStorage.encryptString(
        JSON.stringify({ emailAddress: "fixture@example.com" }),
      ),
    );
    statement.run(
      "gmail:client",
      safeStorage.encryptString("test-only-gmail-client-secret"),
    );
    const legacy = JSON.parse(
      (db.prepare("SELECT value FROM state WHERE id=1").get() as any).value,
    );
    legacy.settings.mailTransport = "gmail";
    legacy.queuePaused = false;
    if (legacy.mailDrafts?.length !== 2)
      throw new Error("Manual draft persistence fixture missing");
    legacy.mailDrafts[1].status = "sending";
    legacy.mailDrafts[1].approvedVersion = legacy.mailDrafts[1].version;
    delete legacy.mailDrafts[1].providerMessageId;
    delete legacy.mailDrafts[1].sentAt;
    db.prepare("UPDATE state SET value=? WHERE id=1").run(
      JSON.stringify(legacy),
    );
    db.close();
  });
  await instance.close();
  instance = undefined;
  const database = await readFile(join(directory, "intelmail.sqlite"));
  if (
    database.includes(Buffer.from("test-only-intelmail-credential-1234")) ||
    database.includes(Buffer.from("test-only-smtp-secret-not-real")) ||
    database.includes(Buffer.from("test-only-gmail-client-secret")) ||
    database.includes(Buffer.from("test-only-gmail-access")) ||
    database.includes(Buffer.from("test-only-gmail-refresh"))
  )
    throw new Error("Credential stored in plaintext");
  // Restart against the same temporary profile to test durability.
  instance = await electron.launch(launchOptions);
  const restored = await instance.firstWindow();
  const persisted = await restored.evaluate(() =>
    (window as any).intelmail.getState(),
  );
  const persistedAcme = persisted.customers.find(
    (c: any) => c.email === "sales@example.com",
  );
  // Profile edits and imported rows survive a restart, and the samples stay gone.
  if (persistedAcme?.contact !== "Edited Contact")
    throw new Error("SQLite state did not persist");
  if (
    persisted.demo ||
    persisted.customers.some((c: any) => c.name === "Northline Studio")
  )
    throw new Error("Sample workspace survived a real import");
  if (
    persisted.customers.find((c: any) => c.email === "sales@example.com")
      ?.sourceRows?.[0]?.Phone !== "12345"
  )
    throw new Error("Original spreadsheet columns did not survive restart");
  if (
    persisted.settings.mailAccounts?.length !== 2 ||
    !persisted.settings.mailAccounts.every((a: any) => a.smtpPasswordSet)
  )
    throw new Error("Saved mail accounts did not survive restart");
  if (
    persisted.mailDrafts?.length !== 2 ||
    persisted.mailDrafts[0].status !== "sent" ||
    persisted.mailDrafts[1].status !== "uncertain" ||
    persisted.mailDrafts[1].approvedVersion !== undefined
  )
    throw new Error("Manual mail records or interrupted-send recovery failed");
  if (
    persisted.settings.mailTransport !== "codex-gmail" ||
    !persisted.queuePaused
  )
    throw new Error("Retired Google API selection was not migrated paused");
  const retiredCount = await instance.evaluate(({ app }) => {
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const { join } = process.getBuiltinModule("node:path");
    const db = new DatabaseSync(
      join(app.getPath("userData"), "intelmail.sqlite"),
    );
    try {
      return (
        db
          .prepare(
            "SELECT count(*) AS n FROM secrets WHERE id IN ('gmail:client','gmail:tokens','gmail:account')",
          )
          .get() as any
      ).n;
    } finally {
      db.close();
    }
  });
  if (retiredCount !== 0)
    throw new Error("Retired Google API secrets were not deleted");
  console.log(
    "Google API retirement migration passed: old channel and encrypted credentials removed, business data preserved",
  );
  const restoredAuth = await restored.evaluate(() =>
    (window as any).intelmail.getAuth(),
  );
  const provider = restoredAuth.providers.find((p: any) => p.id === "deepseek");
  if (!provider?.configured) throw new Error("Encrypted auth did not persist");
  await restored.evaluate(() =>
    (window as any).intelmail.authAction({
      type: "logout",
      providerId: "deepseek",
    }),
  );
  const signedOut = await restored.evaluate(() =>
    (window as any).intelmail.getAuth(),
  );
  if (signedOut.providers.find((p: any) => p.id === "deepseek").configured)
    throw new Error("Logout retained active credentials");
  await restored.evaluate(
    (accountId: string) =>
      (window as any).intelmail.authAction({
        type: "switch",
        providerId: "deepseek",
        accountId,
      }),
    provider.accounts[0].id,
  );
  const switched = await restored.evaluate(() =>
    (window as any).intelmail.getAuth(),
  );
  if (!switched.providers.find((p: any) => p.id === "deepseek").configured)
    throw new Error("Saved account could not be restored");
  await restored.evaluate(
    (accountId: string) =>
      (window as any).intelmail.authAction({
        type: "remove",
        providerId: "deepseek",
        accountId,
      }),
    provider.accounts[0].id,
  );
  if (
    (await restored.evaluate(() => (window as any).intelmail.getState()))
      .settings.generationConcurrency !== 5
  )
    throw new Error("Parallel agent setting was lost on restart");
  console.log("Restart persistence and auth logout/switch/delete passed");
  if (errors.length) throw new Error(errors.join("\n"));
} finally {
  await instance?.close();
  await rm(directory, { recursive: true, force: true });
}
