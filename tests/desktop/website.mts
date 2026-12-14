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
  const login = async (password: string) => {
    await page.getByLabel("网站后台密码").fill(password);
    await button(page, "登录网站后台").click();
    await expect(
      page.getByRole("region", { name: "文章编辑器" }),
    ).toBeVisible();
  };
  const title = page.getByRole("textbox", { name: "标题", exact: true });
  await button(page, "新闻发布").click();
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
