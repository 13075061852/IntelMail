import assert from "node:assert/strict";
import { openAsBlob } from "node:fs";
import { z } from "zod";
import { releaseFileNames, type ReleaseAsset } from "./artifacts.mts";

const assetSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  size: z.number(),
  digest: z.string().nullish(),
  state: z.string(),
});
const releaseSchema = z.object({
  id: z.number().int().positive(),
  tag_name: z.string(),
  draft: z.boolean(),
  html_url: z.string(),
  target_commitish: z.string().optional(),
  assets: z.array(assetSchema),
});
type Remote = z.infer<typeof releaseSchema>;
type Options = {
  repo: string;
  tag: string;
  commit: string;
  assets: ReleaseAsset[];
  token: string;
  notes: string;
  publish: boolean;
  request?: typeof fetch;
};

function validateExisting(
  release: Remote,
  expected: ReleaseAsset[],
  requireAll: boolean,
) {
  for (const item of expected) {
    const found = release.assets.filter((asset) => asset.name === item.name);
    if (!found.length && !requireAll) continue;
    assert.equal(found.length, 1, item.name + " 缺失或重复");
    const remote = found[0];
    assert.ok(
      remote.state === "uploaded" &&
        remote.size === item.size &&
        remote.digest === item.digest,
      item.name + " 与发布资产不一致，已停止。请升级版本号或核对原始构建。",
    );
  }
}

/** Matching uploads are idempotent. There is no path that deletes remote assets. */
export async function uploadRelease({
  repo,
  tag,
  commit,
  assets,
  token,
  notes,
  publish,
  request = fetch,
}: Options) {
  assert.match(repo, /^[\w.-]+\/[\w.-]+$/);
  assert.match(tag, /^v\d+\.\d+\.\d+(?:-[a-zA-Z\d.-]+)?$/);
  assert.match(commit, /^[\da-f]{40}$/i);
  assert.ok(token.trim(), "需要设置 GH_TOKEN");
  assert.deepEqual(
    assets.map((item) => item.name),
    releaseFileNames(tag.slice(1)),
  );
  const base = "/repos/" + repo + "/releases";
  async function api(
    path: string,
    method = "GET",
    json?: unknown,
    asset?: ReleaseAsset,
  ) {
    const domain = asset ? "uploads.github.com" : "api.github.com";
    const res = await request("https://" + domain + base + path, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/vnd.github+json",
        "User-Agent": "IntelMail-Release",
        "Content-Type": asset?.mime ?? "application/json",
      },
      redirect: "error",
      body: asset
        ? await openAsBlob(asset.path)
        : json
          ? JSON.stringify(json)
          : undefined,
      signal: AbortSignal.timeout(asset ? 1_800_000 : 60_000),
    });
    if (!res.ok)
      throw new Error(method + " " + path + " 未成功，HTTP " + res.status);
    return res.json();
  }
  let release: Remote | undefined;
  for (let page = 1; !release; page++) {
    const rows = z
      .array(releaseSchema)
      .parse(await api("?per_page=100&page=" + page));
    release = rows.find((entry) => entry.tag_name === tag);
    if (rows.length < 100) break;
  }
  if (!release) {
    release = releaseSchema.parse(
      await api("", "POST", {
        tag_name: tag,
        target_commitish: commit,
        name: "IntelMail " + tag,
        draft: true,
        prerelease: false,
        body: notes,
      }),
    );
  }
  function checkTag(row: Remote) {
    assert.equal(row.tag_name, tag, "发布标签与本次构建不匹配");
    if (row.target_commitish && /^[a-f\d]{40}$/i.test(row.target_commitish)) {
      assert.equal(
        row.target_commitish.toLowerCase(),
        commit.toLowerCase(),
        "发布目标提交与本次构建不匹配",
      );
    }
  }
  checkTag(release);
  validateExisting(release, assets, !release.draft);
  if (!release.draft) return release;
  for (const item of assets) {
    if (release.assets.some((asset) => asset.name === item.name)) continue;
    const remote = assetSchema.parse(
      await api(
        "/" + release.id + "/assets?name=" + encodeURIComponent(item.name),
        "POST",
        undefined,
        item,
      ),
    );
    validateExisting({ ...release, assets: [remote] }, [item], true);
  }
  // Re-read the entire draft. Never promote a partial or concurrently modified release.
  const verified = releaseSchema.parse(await api("/" + release.id));
  assert.ok(
    verified.id === release.id && verified.tag_name === tag && verified.draft,
  );
  checkTag(verified);
  validateExisting(verified, assets, true);
  if (!publish) return verified;
  const result = releaseSchema.parse(
    await api("/" + release.id, "PATCH", {
      draft: false,
      make_latest: "legacy",
    }),
  );
  assert.ok(
    result.id === release.id && result.tag_name === tag && !result.draft,
  );
  validateExisting(result, assets, true);
  return result;
}
