import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { blake2b } from "@noble/hashes/blake2.js";
import { stringify } from "yaml";
import {
  verifyArtifacts,
  readReleaseNotes,
  type ReleaseAsset,
} from "../scripts/release/artifacts.mts";
import { uploadRelease } from "../scripts/release/upload.mts";

const version = "1.2.3",
  commit = "1".repeat(40),
  tag = "v" + version;
const notes = readReleaseNotes(
  version,
  "<!-- IntelMail v1.2.3 -->\n\n- 改进客户搜索\n- 支持后台下载",
);

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "intelmail-release-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const filename = "IntelMail-Setup-" + version + "-x64.exe";
  const bytes = Buffer.from("MZ-IntelMail-fixture");
  const sha512 = createHash("sha512").update(bytes).digest("base64");
  const blocks = [bytes.subarray(0, 2), bytes.subarray(2)];
  const file = {
    name: "file",
    offset: 0,
    sizes: blocks.map((b) => b.length),
    checksums: blocks.map((b) =>
      Buffer.from(blake2b(b, { dkLen: 18 })).toString("base64"),
    ),
  };
  const meta = {
    version,
    releaseNotes: notes,
    path: filename,
    sha512,
    files: [{ url: filename, sha512, size: bytes.length }],
  };
  const write = () => {
    writeFileSync(join(dir, filename), bytes);
    writeFileSync(
      join(dir, filename + ".blockmap"),
      gzipSync(JSON.stringify({ version: "2", files: [file] })),
    );
    writeFileSync(join(dir, "latest.yml"), stringify(meta));
  };
  write();
  const assets = verifyArtifacts(dir, version, notes);
  return { dir, write, meta, file, assets };
}

test("the release text matches the application version, GitHub draft and update metadata", (t) => {
  const project = JSON.parse(readFileSync("package.json", "utf8"));
  assert.ok(readReleaseNotes(project.version).includes(project.version));
  assert.throws(() => readReleaseNotes("1.2.4", notes), /版本/);
  assert.throws(
    () => readReleaseNotes(version, "<!-- IntelMail v1.2.3 -->\n  "),
    /更新说明/,
  );
  assert.equal(
    readReleaseNotes(version, notes.replaceAll("\n", "\r\n")),
    notes,
  );
  const { dir, meta, write } = fixture(t);
  meta.releaseNotes = "stale";
  write();
  assert.throws(() => verifyArtifacts(dir, version, notes), /更新说明/);
});

test("installer, update metadata, and every differential block must agree", (t) => {
  const { dir, write, meta, file, assets } = fixture(t);
  assert.equal(assets.length, 3);
  assert.ok(assets.every((item) => /^sha256:[a-f\d]{64}$/.test(item.digest)));
  meta.version = "1.2.2";
  write();
  assert.throws(() => verifyArtifacts(dir, version, notes), /版本/);
  meta.version = version;
  meta.files[0].size++;
  write();
  assert.throws(() => verifyArtifacts(dir, version, notes), /大小/);
  meta.files[0].size--;
  write();
  const bytes = readFileSync(assets[0].path);
  bytes[3] ^= 1;
  writeFileSync(assets[0].path, bytes);
  assert.throws(() => verifyArtifacts(dir, version, notes), /SHA-512/);
  file.sizes.pop();
  file.checksums.pop();
  write();
  assert.throws(() => verifyArtifacts(dir, version, notes), /完整/);
  file.checksums[0] = "different";
  write();
  assert.throws(() => verifyArtifacts(dir, version, notes), /块 0/);
});

function mockApi(assets: ReleaseAsset[]) {
  const calls: string[] = [];
  function row(asset: ReleaseAsset, index: number) {
    return {
      id: index + 1,
      name: asset.name,
      size: asset.size,
      state: "uploaded",
      digest: asset.digest,
    };
  }
  const matching = assets.map(row);
  const item = {
    id: 2,
    tag_name: tag,
    html_url: "mock",
    target_commitish: commit,
    draft: true,
    assets: matching.slice(0, 0),
  };
  const older = {
    ...item,
    id: 1,
    tag_name: "v1.2.2",
    draft: false,
    assets: [{ ...matching[2], digest: "historical" }],
  };
  const settings = {
    created: false,
    failAt: "",
    failList: false,
    incomplete: false,
  };
  const request: typeof fetch = async (url, options) => {
    const endpoint = new URL(String(url));
    const method = options?.method ?? "GET";
    const name = endpoint.searchParams.get("name");
    const action = method + " " + (name ?? endpoint.pathname.split("/").at(-1));
    calls.push(action);
    assert.equal(
      new Headers(options?.headers).get("Authorization"),
      "Bearer local-fixture",
    );
    assert.equal(options?.redirect, "error");
    if (action === "GET releases")
      return settings.failList
        ? new Response("", { status: 403 })
        : Response.json(settings.created ? [older, item] : [older]);
    if (action === "POST releases") {
      assert.equal(settings.created, false);
      const body = JSON.parse(String(options?.body));
      assert.equal(body.draft, true);
      assert.equal(body.body, notes);
      assert.equal(body.target_commitish, commit);
      settings.created = true;
      return Response.json(item);
    }
    if (action === "GET 2")
      return Response.json(
        settings.incomplete ? { ...item, assets: item.assets.slice(1) } : item,
      );
    if (action === "PATCH 2") {
      assert.equal(JSON.parse(String(options?.body)).draft, false);
      assert.deepEqual(item.assets, matching);
      item.draft = false;
      return Response.json(item);
    }
    if (method === "POST" && name) {
      assert.equal(endpoint.hostname, "uploads.github.com");
      assert.ok(endpoint.pathname.endsWith("/2/assets"));
      assert.equal(item.draft, true);
      if (settings.failAt === name) return new Response("", { status: 503 });
      const asset = matching.find((row) => row.name === name)!;
      assert.ok(asset && !item.assets.some((row) => row.name === name));
      const body = await new Response(options?.body).arrayBuffer();
      assert.equal(
        "sha256:" +
          createHash("sha256").update(Buffer.from(body)).digest("hex"),
        asset.digest,
      );
      item.assets.push(asset);
      return Response.json(asset);
    }
    throw new Error("Unexpected release operation " + action);
  };
  return {
    calls,
    item,
    matching,
    settings,
    run: (publish = false) =>
      uploadRelease({
        repo: "test/mail",
        commit,
        tag,
        assets,
        token: "local-fixture",
        notes,
        publish,
        request,
      }),
  };
}

test("a release starts as a verified draft and only promotes on request", async (t) => {
  const { assets } = fixture(t);
  const { calls, run } = mockApi(assets);
  assert.equal((await run()).draft, true);
  assert.deepEqual(calls, [
    "GET releases",
    "POST releases",
    ...assets.map((a) => "POST " + a.name),
    "GET 2",
  ]);
  calls.length = 0;
  assert.equal((await run(true)).draft, false);
  assert.deepEqual(calls, ["GET releases", "GET 2", "PATCH 2"]);
  calls.length = 0;
  await run(true);
  assert.deepEqual(calls, ["GET releases"]);
});

test("retry after a failed upload skips exact matches and won't publish a partial draft", async (t) => {
  const { assets } = fixture(t);
  const { settings, item, calls, run } = mockApi(assets);
  settings.failAt = assets[1].name;
  await assert.rejects(run(true), /HTTP 503/);
  assert.equal(item.assets.length, 1);
  assert.ok(item.draft);
  calls.length = 0;
  settings.failAt = "";
  settings.incomplete = true;
  await assert.rejects(run(true), /缺失/);
  assert.deepEqual(calls, [
    "GET releases",
    "POST " + assets[1].name,
    "POST latest.yml",
    "GET 2",
  ]);
  assert.ok(item.draft);
  settings.incomplete = false;
  await run(true);
  assert.equal(item.draft, false);
});

test("permission errors, mismatched commits, assets and incomplete public releases fail closed", async (t) => {
  const { settings, calls, item, matching, run } = mockApi(fixture(t).assets);
  settings.failList = true;
  await assert.rejects(run(), /HTTP 403/);
  settings.failList = false;
  settings.created = true;
  item.target_commitish = "2".repeat(40);
  await assert.rejects(run(), /提交/);
  item.target_commitish = commit;
  item.assets = [{ ...matching[0], digest: "changed" }];
  await assert.rejects(run(), /不一致/);
  item.draft = false;
  item.assets = matching.slice(0, 1);
  await assert.rejects(run(true), /缺失/);
  assert.deepEqual(calls, Array(4).fill("GET releases"));
});
