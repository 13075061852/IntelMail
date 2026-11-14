import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
test("published installers use the public release repository", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const publish = pkg.build.publish[0];
  // A private source repo returns 404 to the anonymous updater, so releases
  // must live in a public repository that holds installers only.
  assert.equal(publish.owner, "13075061852");
  assert.equal(publish.repo, "IntelMail-Release");
  assert.equal(publish.releaseType, "release");
  assert.ok(pkg.scripts.release.includes("publish-release.mjs"));
});
