import { resolve } from "node:path";
import {
  releaseDirectory,
  releaseFileNames,
} from "../scripts/release/artifacts.mts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { verifiedByCI } from "../scripts/release/ci.mts";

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
  assert.match(
    pkg.scripts.release,
    /npm run release:build && npm run release:ci && tsx scripts\/publish-release/,
  );
  assert.match(pkg.scripts["release:build"], /verify:lock && npm run build$/);
  assert.match(
    pkg.scripts.pack,
    /electron-builder --win nsis --x64 --publish never .*&& tsx scripts\/verify-package\.mts --built$/,
  );
  assert.match(
    pkg.scripts["verify:installer"],
    /verify-package\.mts --installer/,
  );
  assert.equal(
    pkg.scripts.validate,
    "npm run release:build && npm run validate:built",
  );
  assert.match(
    pkg.scripts["validate:built"],
    /verify:structure && npm run format:check && npm test && npm run test:desktop:built$/,
  );
  assert.match(pkg.scripts["release:check"], /publish-release\.mts --check$/);
  assert.match(pkg.scripts["release:verify"], /publish-release\.mts --verify$/);
  assert.doesNotMatch(pkg.scripts.release, /--publish/);
});

test("CI owns the full suite, tags compile in parallel and require validation before staging", () => {
  function workflow(file: string, job: string) {
    const config = parse(
      readFileSync(".github/workflows/" + file + ".yml", "utf8"),
    );
    const steps: {
      run?: string;
      uses?: string;
      if?: string;
      env?: Record<string, string>;
    }[] = config.jobs[job].steps;
    const runs = steps.map((step) => step.run ?? "");
    const ci = runs.indexOf("npm ci --ignore-scripts"),
      electron = runs.indexOf("node node_modules/electron/install.js"),
      validation = runs.indexOf("npm run validate");
    assert.ok(ci >= 0 && electron > ci);
    return { config, steps, runs, electron, validation };
  }
  const ci = workflow("ci", "verify");
  assert.equal(ci.config.permissions.contents, "read");
  assert.ok(ci.config.on.pull_request !== undefined);
  assert.ok(
    ci.validation > ci.electron && ci.steps.every((s) => !s.env?.GH_TOKEN),
  );
  const release = workflow("release", "build");
  assert.deepEqual(release.config.on.push.tags, ["v*"]);
  const build = release.runs.findIndex((run) =>
    run.includes("electron-builder --win nsis --x64 --publish never"),
  );
  const upload = release.runs.findIndex((run) =>
    run.endsWith("scripts/publish-release.mts --draft"),
  );
  const compile = release.runs.indexOf("npm run release:build");
  const gate = release.runs.indexOf("npm run release:ci");
  const verify = release.runs.indexOf("npm run release:verify");
  assert.equal(release.config.permissions.actions, "read");
  assert.equal(release.validation, -1);
  assert.ok(
    verify > 0 && verify < release.electron && release.electron < compile,
  );
  assert.ok(compile < build && build < gate && gate < upload);
  assert.equal(
    release.steps[verify].if,
    "steps.release.outputs.build == 'false'",
  );
  for (const i of [release.electron, compile, build, gate, upload])
    assert.equal(release.steps[i].if, "steps.release.outputs.build == 'true'");
  assert.equal(
    release.steps.find((s) => s.uses?.includes("upload-artifact"))?.if,
    "failure() && steps.stage.outcome == 'failure'",
  );
  assert.ok(
    release.runs.every((run) => !run.includes("publish-release.mts --publish")),
  );
});

const sha = "1".repeat(40);
const green = {
  id: 3,
  event: "push",
  head_branch: "main",
  head_sha: sha,
  status: "completed",
  conclusion: "success",
};
function lookup(...responses: (object[] | number)[]) {
  return verifiedByCI(
    "example/mail",
    sha,
    "read-only",
    async (url, init) => {
      const target = new URL(String(url));
      assert.equal(
        target.pathname,
        "/repos/example/mail/actions/workflows/ci.yml/runs",
      );
      assert.equal(target.searchParams.get("head_sha"), sha);
      assert.equal(target.searchParams.get("event"), "push");
      assert.equal(init?.redirect, "error");
      const next = responses.shift();
      assert.ok(next, "unexpected extra request");
      return typeof next === "number"
        ? new Response("", { status: next })
        : Response.json({ workflow_runs: next });
    },
    async () => {},
  );
}

test("only a matching push to a trusted branch can supply CI evidence", async () => {
  assert.equal(await lookup([green]), true);
  assert.equal(await lookup([]), false);
  assert.equal(
    await lookup([
      { ...green, event: "pull_request" },
      { ...green, head_branch: "feature" },
      { ...green, head_sha: "2".repeat(40) },
    ]),
    false,
  );
  assert.equal(
    await lookup(
      [{ ...green, status: "in_progress", conclusion: null }],
      [green],
    ),
    true,
  );
});

test("failed or missing in-flight CI cannot turn into a fast pass", async () => {
  for (const conclusion of [
    "failure",
    "cancelled",
    "skipped",
    "timed_out",
    null,
  ]) {
    await assert.rejects(
      lookup([green, { ...green, id: 4, conclusion }]),
      /未通过/,
    );
  }
  const running = { ...green, status: "queued", conclusion: null };
  await assert.rejects(lookup([running], []), /丢失/);
  await assert.rejects(lookup([running], [{ ...green, id: 2 }]), /丢失/);
  await assert.rejects(lookup(403), /403/);
  await assert.rejects(lookup(...Array(90).fill([running])), /超时/);
});
