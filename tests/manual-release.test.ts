import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("updates are installed manually from the private repository", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  // Nothing in the app polls a feed any more, so no updater runtime is shipped.
  assert.equal(pkg.dependencies["electron-updater"], undefined);
  assert.equal(pkg.build.publish[0].repo, "IntelMail");
  assert.equal(pkg.build.publish[0].releaseType, undefined);

  const bridge = readFileSync("shared/domain.ts", "utf8");
  assert.match(bridge, /openReleases\(\): Promise<void>/);
  assert.match(bridge, /appVersion\(\): Promise<string>/);
  assert.doesNotMatch(bridge, /checkUpdate|installUpdate|UpdateInfo/);

  const main = readFileSync("electron/main.ts", "utf8");
  assert.match(main, /IntelMail\/releases/);
  assert.doesNotMatch(main, /setupUpdater|electron-updater/);

  const script = readFileSync("scripts/publish-release.mjs", "utf8");
  assert.doesNotMatch(script, /latest\.yml/);
  assert.match(script, /IntelMail-Setup-/);
});
