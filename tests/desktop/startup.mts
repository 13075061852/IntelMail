import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import type { Scenario } from "./fixture.mts";

export const startup: Scenario = async (desktop) => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const { app, page } = await desktop.open();
  const runtime = await app.evaluate(({ app }) => ({
    version: app.getVersion(),
    resources: process.resourcesPath,
  }));
  assert.equal(runtime.version, pkg.version);
  const update = await page.evaluate(() => window.intelmail!.getAppUpdate());
  assert.equal(update.currentVersion, pkg.version);
  assert.equal(update.supported, true);

  const channel = parse(
    readFileSync(join(runtime.resources, "app-update.yml"), "utf8"),
    { maxAliasCount: 0 },
  );
  const expected = pkg.build.publish[0];
  assert.equal(expected.provider, "github");
  assert.equal(expected.private, false);
  for (const key of ["provider", "owner", "repo", "private"])
    assert.equal(channel[key], expected[key], "更新配置不匹配 " + key);
};
