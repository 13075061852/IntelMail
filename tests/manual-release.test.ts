import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("the app ships no update mechanism at all", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(pkg.dependencies["electron-updater"], undefined);
  assert.equal(pkg.build.publish[0].repo, "IntelMail");

  const domain = readFileSync("shared/domain.ts", "utf8");
  assert.doesNotMatch(
    domain,
    /openReleases|appVersion|checkUpdate|installUpdate/,
  );

  const main = readFileSync("electron/main.ts", "utf8");
  assert.doesNotMatch(main, /setupUpdater|electron-updater|releases/);

  const ui = readFileSync("src/main.tsx", "utf8");
  assert.doesNotMatch(ui, /软件更新|openReleases|checkUpdate/);

  const preload = readFileSync("electron/preload.cts", "utf8");
  assert.doesNotMatch(preload, /app:version|app:releases|update:check/);

  // Installers are still published by hand for manual installation.
  const script = readFileSync("scripts/publish-release.mjs", "utf8");
  assert.match(script, /IntelMail-Setup-/);
  assert.doesNotMatch(script, /latest\.yml/);
});
