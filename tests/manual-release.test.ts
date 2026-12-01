import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("release packaging and publish script stay aligned for electron-updater", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.ok(pkg.dependencies["electron-updater"]);
  assert.equal(pkg.build.publish[0].repo, "IntelMail");
  assert.equal(pkg.build.publish[0].private, false);
  assert.equal(
    pkg.build.win.artifactName,
    "IntelMail-Setup-${version}-x64.${ext}",
  );

  const script = readFileSync("scripts/publish-release.mjs", "utf8");
  assert.match(script, /IntelMail-Setup-/);
  assert.match(script, /latest\.yml/);
  assert.match(script, /\.blockmap/);
});
