import { resolve } from "node:path";
import {
  releaseDirectory,
  releaseFileNames,
} from "../scripts/release/artifacts.mts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

test("empty release overrides resolve to the build output and never to the working directory", () => {
  for (const value of [undefined, "", "   ", "\t"]) {
    assert.equal(releaseDirectory(value), resolve("release"));
  }
  assert.equal(
    releaseDirectory("  path with spaces  "),
    resolve("path with spaces"),
  );
  assert.equal(releaseDirectory(resolve("artifacts")), resolve("artifacts"));
});

test("release packaging and publish script stay aligned for electron-updater", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.ok(pkg.dependencies["electron-updater"]);
  assert.equal(pkg.build.publish[0].repo, "IntelMail");
  assert.equal(pkg.build.publish[0].private, false);
  assert.equal(
    pkg.build.win.artifactName,
    "IntelMail-Setup-${version}-x64.${ext}",
  );

  const installer = pkg.build.win.artifactName
    .replace("${version}", pkg.version)
    .replace("${ext}", "exe");
  assert.deepEqual(releaseFileNames(pkg.version), [
    installer,
    installer + ".blockmap",
    "latest.yml",
  ]);
  assert.match(pkg.scripts.release, /npm run validate/);
  assert.match(
    pkg.scripts.pack,
    /electron-builder --win nsis --x64 --publish never .*&& tsx scripts\/verify-package\.mts --built$/,
  );
  assert.match(
    pkg.scripts["verify:installer"],
    /verify-package\.mts --installer/,
  );
  assert.match(pkg.scripts.validate, /test:desktop/);
  assert.match(pkg.scripts["release:verify"], /publish-release\.mts --verify$/);
  assert.doesNotMatch(pkg.scripts.release, /--publish/);
});

test("CI and tag builds share validation and keep publication manual", () => {
  function workflow(file: string, job: string) {
    const config = parse(
      readFileSync(".github/workflows/" + file + ".yml", "utf8"),
    );
    const steps: { run?: string; env?: Record<string, string> }[] =
      config.jobs[job].steps;
    const runs = steps.map((step) => step.run ?? "");
    const ci = runs.indexOf("npm ci --ignore-scripts"),
      electron = runs.indexOf("node node_modules/electron/install.js"),
      validation = runs.indexOf("npm run validate");
    assert.ok(ci >= 0 && electron > ci && validation > electron);
    assert.ok(steps.slice(0, validation + 1).every((s) => !s.env?.GH_TOKEN));
    return { config, runs, validation };
  }
  const ci = workflow("ci", "verify");
  assert.equal(ci.config.permissions.contents, "read");
  assert.ok(ci.config.on.pull_request !== undefined);
  const release = workflow("release", "build");
  assert.deepEqual(release.config.on.push.tags, ["v*"]);
  const build = release.runs.findIndex((run) =>
    run.includes("electron-builder --win nsis --x64 --publish never"),
  );
  const upload = release.runs.findIndex((run) =>
    run.endsWith("scripts/publish-release.mts --draft"),
  );
  assert.ok(release.validation < build && build < upload);
  assert.ok(
    release.runs.every((run) => !run.includes("publish-release.mts --publish")),
  );
});
