import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { blake2b } from "@noble/hashes/blake2.js";
import { parse } from "yaml";
import { z } from "zod";
import { normalizeReleaseNotes } from "../../shared/app-update.ts";

const manifest = z.object({
  version: z.string(),
  releaseNotes: z.string(),
  path: z.string(),
  sha512: z.string(),
  files: z
    .array(
      z.object({
        url: z.string(),
        sha512: z.string(),
        size: z.number().int().positive(),
      }),
    )
    .length(1),
});
const mapSchema = z.object({
  version: z.literal("2"),
  files: z
    .array(
      z.object({
        name: z.literal("file"),
        offset: z.literal(0),
        sizes: z.array(z.number().int().positive()).min(1),
        checksums: z.array(z.string()),
      }),
    )
    .length(1),
});

export type ReleaseAsset = {
  name: string;
  path: string;
  size: number;
  digest: string;
  mime: string;
};
// An empty environment variable can survive a PowerShell reset. Never let it
// redirect validation or a packaged launch to the working directory.
export function releaseDirectory(value?: string) {
  return resolve(value?.trim() || "release");
}

export function releaseFileNames(version: string) {
  assert.match(version, /^\d+\.\d+\.\d+(?:-[a-zA-Z\d.-]+)?$/);
  const installer = `IntelMail-Setup-${version}-x64.exe`;
  return [installer, installer + ".blockmap", "latest.yml"];
}
// electron-builder includes build/release-notes.md in latest.yml. Keep the
// same copy in the GitHub draft and reject a previous version's announcement.
export function readReleaseNotes(
  version: string,
  source = readFileSync("build/release-notes.md", "utf8"),
) {
  const notes = source.replace(/\r\n?/g, "\n").trim();
  const marker = "<!-- IntelMail v" + version + " -->";
  assert.equal(
    notes.split("\n", 1)[0],
    marker,
    "请将 build/release-notes.md 更新为本次版本 " + version,
  );
  assert.ok(
    notes.length <= 5000 && normalizeReleaseNotes(notes),
    "请填写本次更新说明，最多 5000 个字符",
  );
  return notes;
}

export function verifyArtifacts(
  folder: string,
  version: string,
  notes = readReleaseNotes(version),
): ReleaseAsset[] {
  const names = releaseFileNames(version);
  const installer = names[0];
  const [exe, diff, yaml] = names.map((name) => {
    const path = join(folder, name);
    const stat = lstatSync(path);
    assert.ok(stat.isFile() && stat.size > 0, name + " 不是有效的发布文件");
    return { name, path, bytes: readFileSync(path) };
  });
  assert.equal(exe.bytes.subarray(0, 2).toString(), "MZ", "安装程序格式不正确");
  const data = manifest.parse(
    parse(yaml.bytes.toString("utf8"), { maxAliasCount: 0 }),
  );
  assert.equal(data.version, version, "更新清单版本错误");
  assert.equal(
    data.releaseNotes.replace(/\r\n?/g, "\n").trim(),
    notes,
    "更新清单与本次更新说明不一致",
  );
  assert.equal(data.path, installer, "更新清单路径错误");
  assert.equal(data.files[0].url, installer, "更新清单文件名错误");
  assert.equal(data.files[0].size, exe.bytes.length, "更新清单文件大小错误");
  const sha512 = createHash("sha512").update(exe.bytes).digest("base64");
  assert.equal(data.sha512, sha512, "更新清单 SHA-512 不匹配");
  assert.equal(data.files[0].sha512, sha512, "文件 SHA-512 不匹配");
  const map = mapSchema.parse(
    JSON.parse(
      gunzipSync(diff.bytes, { maxOutputLength: 64 * 1024 * 1024 }).toString(
        "utf8",
      ),
    ),
  ).files[0];
  assert.equal(map.checksums.length, map.sizes.length, "差分文件块数量不匹配");
  let offset = 0;
  for (const [index, size] of map.sizes.entries()) {
    const block = exe.bytes.subarray(offset, offset + size);
    assert.equal(block.length, size, "差分文件越界");
    const checksum = Buffer.from(blake2b(block, { dkLen: 18 })).toString(
      "base64",
    );
    assert.equal(
      map.checksums[index],
      checksum,
      "差分文件内容不匹配，块 " + index,
    );
    offset += size;
  }
  assert.equal(offset, exe.bytes.length, "差分文件未覆盖完整安装包");
  return [exe, diff, yaml].map(({ name, path, bytes }) => ({
    name,
    path,
    size: bytes.length,
    digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
    mime: name.endsWith(".yml") ? "text/yaml" : "application/octet-stream",
  }));
}
