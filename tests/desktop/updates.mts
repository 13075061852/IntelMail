import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeReleaseNotes } from "../../shared/app-update.ts";
import { button, capture, state, type Scenario } from "./fixture.mts";

type OfflineActions =
  "offer" | "poll" | "stats" | "fail" | "done" | "busy" | "idle";
type Offline = {
  imUpdates: (action: OfflineActions) => Promise<{
    downloads: number;
    installs: number;
    checks: number;
    autoDownload: boolean;
    autoInstall: boolean;
    links: number;
  }>;
};

export const updates: Scenario = async (desktop) => {
  const { page, app } = await desktop.open("updates");
  const invoke = (action: OfflineActions) =>
    app.evaluate(
      (_, value: OfflineActions) =>
        (globalThis as unknown as Offline).imUpdates(value),
      action,
    );
  const snapshot = () => page.evaluate(() => window.intelmail!.getAppUpdate());
  const offer = page.getByRole("dialog", { name: "发现新版本" });
  const ready = page.getByRole("dialog", { name: "更新已下载" });
  const shortcut = page.locator(".update-shortcut");
  const panel = page.getByRole("region", { name: "软件更新" });
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  const notes = normalizeReleaseNotes(
    readFileSync("build/release-notes.md", "utf8"),
  );
  assert.ok(notes);
  await page.setViewportSize({ width: 1220, height: 800 });

  // The startup check resolves while the user is in a customer form.
  await button(page, "添加客户").click();
  const editor = page.getByRole("dialog", { name: "添加客户" });
  await expect(editor).toBeVisible();
  await invoke("offer");
  await expect.poll(async () => (await snapshot()).phase).toBe("available");
  await expect(shortcut).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(editor).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(offer).toBeVisible();
  await expect(offer).toContainText("IntelMail v" + version);
  await expect(offer).toContainText("144.0 MB");
  assert.equal((await snapshot()).releaseNotes, notes);
  assert.ok(await offer.locator("li").count());
  assert.equal((await invoke("stats")).downloads, 0);
  assert.equal((await invoke("stats")).autoDownload, false);
  await capture(page, "update-offer");
  await offer.getByRole("button", { name: "稍后再说" }).click();
  await expect(offer).toHaveCount(0);
  const result = await invoke("poll");
  assert.equal(result.checks, 2);
  assert.equal(result.downloads, 0);
  await expect(shortcut).toBeVisible();
  await button(page, "设置").click();
  await expect(panel).toContainText("发现新版本", { timeout: 15_000 });
  await expect(offer).toHaveCount(0);
  await panel.getByRole("button", { name: "查看更新" }).click();
  await expect(offer).toBeVisible();
  await offer.getByRole("button", { name: "发布页" }).click();
  await expect.poll(async () => (await invoke("stats")).links).toBe(1);
  await page.keyboard.press("Escape");
  await expect(offer).toHaveCount(0);
  await panel.getByRole("button", { name: "检查更新" }).click();
  await expect(offer).toBeVisible();
  await page.setViewportSize({ width: 800, height: 600 });
  await expect(
    offer.getByRole("button", { name: "立即下载" }),
  ).toBeInViewport();
  await capture(page, "update-small");
  await offer.getByRole("button", { name: "立即下载" }).click();
  await expect(offer).toHaveCount(0);
  await expect(panel.getByRole("progressbar")).toHaveJSProperty("value", 42);
  await expect(panel).toContainText("4.0 MB/s");
  await panel.scrollIntoViewIfNeeded();
  await capture(page, "update-settings");
  assert.equal((await invoke("stats")).downloads, 1);
  await button(page, "客户").click();
  await page.setViewportSize({ width: 1220, height: 800 });
  await expect(shortcut).toContainText("42%");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await capture(page, "update-background");
  await shortcut.click();
  const progress = page.getByRole("dialog", { name: "正在后台下载" });
  await expect(progress.getByRole("progressbar")).toHaveJSProperty("value", 42);
  await capture(page, "update-progress");
  await button(page, "继续在后台下载").click();
  await invoke("fail");
  const failure = page.getByRole("dialog", { name: "更新下载失败" });
  await expect(failure).toContainText("网络");
  await capture(page, "update-retry");
  await button(page, "重试下载").click();
  await expect(failure).toHaveCount(0);
  await expect.poll(async () => (await invoke("stats")).downloads).toBe(2);

  // Downloading is independent of the current route. Completing it must not
  // discard or bypass a dirty editor, even after postponing once.
  await button(page, "公司资料").click();
  const company = page.locator('input[name="name"]').first();
  await company.fill("Keep my local draft");
  await invoke("done");
  await expect(ready).toBeVisible();
  await expect(ready).toContainText("IntelMail v" + version);
  await capture(page, "update-ready");
  const completed = await invoke("stats");
  assert.equal(completed.autoInstall, false);
  assert.equal(completed.installs, 0);
  await button(page, "稍后安装").click();
  await expect(ready).toHaveCount(0);
  await expect(company).toHaveValue("Keep my local draft");
  await shortcut.click();
  await button(page, "立即重启并安装").click();
  await expect(
    page.getByRole("dialog", { name: "有未保存的修改" }),
  ).toBeVisible();
  await button(page, "继续编辑").click();
  await expect(company).toHaveValue("Keep my local draft");
  await expect(ready).toHaveCount(0);
  assert.equal((await invoke("stats")).installs, 0);
  await button(page, "保存资料").click();
  await expect
    .poll(async () => (await state(page)).company.name)
    .toBe("Keep my local draft");
  await button(page, "设置").click();
  await expect(panel).toContainText("已下载");
  await invoke("busy");
  await panel.getByRole("button", { name: "安装更新" }).click();
  await button(page, "立即重启并安装").click();
  await expect(ready.getByRole("alert")).toContainText("请等待完成");
  await capture(page, "update-busy");
  assert.equal((await invoke("idle")).installs, 0);
  await ready.getByRole("button", { name: "立即重启并安装" }).click();
  await expect.poll(async () => (await invoke("stats")).installs).toBe(1);
  assert.equal((await snapshot()).phase, "installing");
};
