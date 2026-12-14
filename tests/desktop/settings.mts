import { expect, type Page } from "@playwright/test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { button, capture, state, type Scenario } from "./fixture.mts";

const auth = (page: Page) => page.evaluate(() => window.intelmail!.getAuth());
const account = async (page: Page) =>
  (await auth(page)).providers.find((p) => p.id === "openai");

export async function configureTestModel(page: Page) {
  const dummy = "intelmail-test-only-" + crypto.randomUUID();
  await button(page, "设置").click();
  await button(page, "登录配置").click();
  await page.getByRole("textbox", { name: "搜索供应商" }).fill("OpenAI");
  const provider = page
    .locator(".auth-provider")
    .filter({ has: page.getByText("OpenAI", { exact: true }) })
    .first();
  await provider.getByRole("button", { name: "API Key", exact: true }).click();
  const prompt = page.locator(".login-prompt-form");
  await expect(prompt.locator("input")).toHaveAttribute("type", "password");
  await prompt.locator("input").fill(dummy);
  await prompt.getByRole("button", { name: "继续" }).click();
  await expect(provider.getByText("已配置", { exact: true })).toBeVisible();
  assert.equal((await account(page))?.configured, true);
  assert.equal(JSON.stringify(await auth(page)).includes(dummy), false);
  assert.equal(JSON.stringify(await state(page)).includes(dummy), false);
  await button(page, "关闭弹窗").click();
  return dummy;
}

export const settings: Scenario = async (desktop) => {
  const { page, app } = await desktop.open();
  assert.equal(
    await app.evaluate(({ safeStorage }) =>
      safeStorage.isEncryptionAvailable(),
    ),
    true,
  );
  assert.equal((await account(page))?.configured, false);
  const before = await page.evaluate(() =>
    window.intelmail!.leadSearchStatus(),
  );
  assert.equal(before.provider, "openai");
  assert.equal(before.configured, false);
  const dummy = await configureTestModel(page);
  await capture(page, "settings-auth");
  await desktop.close();
  const files = (await readdir(desktop.directory)).filter((name) =>
    name.startsWith("intelmail.sqlite"),
  );
  assert.ok(files.length);
  for (const name of files)
    assert.equal(
      (await readFile(join(desktop.directory, name))).includes(
        Buffer.from(dummy),
      ),
      false,
    );
  const reopened = (await desktop.open()).page;
  assert.equal((await account(reopened))?.configured, true);
  const available = await reopened.evaluate(() =>
    window.intelmail!.leadSearchStatus(),
  );
  assert.equal(available.configured, true);
  await reopened.evaluate(() =>
    window.intelmail!.authAction({ type: "logout", providerId: "openai" }),
  );
  assert.equal((await account(reopened))?.configured, false);
};
