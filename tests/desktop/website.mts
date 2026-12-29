import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import {
  websiteNewsTargetLanguages,
  type WebsiteNewsDraft,
} from "../../shared/website/news.ts";
import { button, capture, type Scenario } from "./fixture.mts";

type Offline = {
  imWebsite: {
    connected: boolean;
    invalidList: boolean;
    paths: string[];
    saves: WebsiteNewsDraft[];
    batches: string[][];
  };
};
export const website: Scenario = async (desktop) => {
  const { app, page } = await desktop.open("website");
  const inspect = () =>
    app.evaluate(() => (globalThis as unknown as Offline).imWebsite);
  const expire = async () => {
    await app.evaluate(() => {
      (globalThis as unknown as Offline).imWebsite.connected = false;
    });
    await button(page, "刷新").click();
    await expect(page.getByText(/未保存的编辑暂留/)).toBeVisible();
  };
  const authenticate = async (password: string) => {
    await page.getByLabel("网站后台密码").fill(password);
    await page.getByLabel("记住登录状态").uncheck();
    await button(page, "登录网站后台").click();
  };
  const login = async (password: string) => {
    await authenticate(password);
    await expect(
      page.getByRole("region", { name: "文章编辑器" }),
    ).toBeVisible();
  };
  const title = page.getByRole("textbox", { name: "标题", exact: true });
  await page.setViewportSize({ width: 1366, height: 768 });
  await button(page, "网站商品").click();
  await authenticate("wrong");
  await expect(page.getByText("网站后台密码不正确")).toBeVisible();
  await authenticate("original");
  const product = page.locator(".website-products-rail").getByText("Dome Tent");
  await expect(product).toBeVisible();
  assert.ok(!(await inspect()).paths.includes("/api/admin/inquiries"));
  await button(page, "编辑一级分类").click();
  await expect(page.getByText(/译名由官网自动更新/)).toBeVisible();
  await expect(button(page, "保存到网站")).toBeDisabled();
  await capture(page, "website-category");
  await button(page, "关闭分类编辑").click();
  await product.click();
  await expect(page.getByLabel("型号", { exact: true })).toHaveValue("DC-001");
  await capture(page, "website-products");
  await button(page, "网站联系").click();
  await expect(page.getByRole("alert")).toContainText("留言数据");
  await expect(button(page, "退出网站后台")).toBeVisible();
  await button(page, "邮件订阅").click();
  await expect(page.getByText("意大利语", { exact: true })).toBeVisible();
  await page.getByLabel("搜索订阅邮箱、语言或来源").fill("OEM");
  await expect(page.getByText("OEM / ODM 页订阅")).toBeVisible();
  await button(page, "网站商品").click();
  await expect(product).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await app.evaluate(() => {
    (globalThis as unknown as Offline).imWebsite.invalidList = false;
  });
  await button(page, "网站联系").click();
  await button(page, "客户留言").click();
  await expect(page.getByText("西班牙语", { exact: true })).toBeVisible();
  const search = page.getByLabel("搜索网站留言");
  await search.fill("unknown");
  await expect(page.getByText("没有符合筛选条件的留言")).toBeVisible();
  await search.fill("Madrid");
  await expect(page.getByText("批发询价 #79 · 留言原文")).toBeVisible();
  await expect(page.getByText("Spain / Madrid")).toBeVisible();
  await expect(page.getByText("邮件服务商已接收")).toBeVisible();
  await capture(page, "website-inquiries");
  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 600 });
    await page
      .locator(".website-inquiry-reading")
      .evaluate((el) => (el.scrollTop = 0));
    await expect(page.getByText("批发询价 #79 · 留言原文")).toBeInViewport();
    await expect(button(page, "标记为已回复")).toBeInViewport();
    const workspace = page.locator(".website-inquiries-workspace");
    assert.ok(
      await workspace.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    await capture(page, "website-inquiries-" + width);
    await page.getByText("邮件服务商已接收").scrollIntoViewIfNeeded();
    await expect(page.getByText("邮件服务商已接收")).toBeInViewport();
  }
  await button(page, "标记为已回复").click();
  await expect(page.locator(".website-inquiry-name")).toContainText("已回复");
  await button(page, "邮件订阅").click();
  await expect(page.getByText("意大利语", { exact: true })).toBeVisible();
  await capture(page, "website-subscriptions-800");
  await button(page, "网站商品").click();
  await expect(product).toBeVisible();
  await button(page, "编辑一级分类").click();
  await expect(page.getByText(/译名由官网自动更新/)).toBeVisible();
  await capture(page, "website-category-800");
  await button(page, "关闭分类编辑").click();
  await page.setViewportSize({ width: 1366, height: 768 });
  await button(page, "新闻发布").click();
  await page
    .locator(".website-news-list button")
    .filter({ hasText: "Fallback story" })
    .click();
  await expect(title).toHaveValue("Fallback story");
  const chooseLanguage = async (name: string) => {
    await page.getByRole("combobox", { name: "编辑语言" }).click();
    await page.getByRole("option", { name }).click();
  };
  await chooseLanguage("法语");
  await expect(title).toHaveValue("Essai");
  await chooseLanguage("西班牙语");
  await expect(page.locator(".website-news-language-status")).toContainText(
    "官网暂无该语言译文",
  );
  await expect(title).toHaveValue("");
  const paths = (await inspect()).paths;
  assert.deepEqual(
    paths.filter((path) => path.startsWith("/api/news/")),
    ["/api/news/fallback?lang=es"],
  );
  await capture(page, "website-missing-translation");
  await page.setViewportSize({ width: 1440, height: 930 });
  const story = page
    .locator(".website-news-list button")
    .filter({ hasText: "Offline story" });
  await story.click();
  await title.fill("Edited offline title");
  await button(page, "一键生成其他语言").click();
  const retry = button(page, "仅重试 1 种未完成语言");
  await expect(retry).toBeEnabled();
  await expect(page.getByText(/已保留 .*种译文/)).toBeVisible();
  assert.equal((await inspect()).saves.length, 0);
  await capture(page, "website-partial");
  await expire();
  await login("original");
  await expect(title).toHaveValue("Edited offline title");
  await retry.click();
  await expect.poll(async () => (await inspect()).saves.length).toBe(1);
  const { batches, saves } = await inspect();
  assert.deepEqual(batches, [
    [...websiteNewsTargetLanguages],
    [websiteNewsTargetLanguages.at(-1)],
  ]);
  assert.equal(saves[0].status, "draft");
  assert.equal(saves[0].titleEn, "Edited offline title");
  for (const code of websiteNewsTargetLanguages)
    assert.equal(saves[0].translations?.[code]?.title, "Title " + code);
  await expect(page.getByText(/已自动保存 .*种译文/)).toBeVisible();
  await title.fill("Only visible in session A");
  await button(page, "客户").click();
  await expect(page.locator("h1").first()).toHaveText(/客户/);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].close();
  });
  const guard = page.getByRole("dialog", { name: "有未保存的修改" });
  await expect(guard).toContainText("网站文章");
  await expect(button(page, "保存后离开")).toHaveCount(0);
  await button(page, "继续编辑").click();
  await button(page, "新闻发布").click();
  await expect(title).toHaveValue("Only visible in session A");
  await expire();
  await login("different");
  await expect(title).toHaveCount(0);
  await expect(page.getByText("Only visible in session A")).toHaveCount(0);
  assert.equal((await inspect()).saves.length, 1);
};
