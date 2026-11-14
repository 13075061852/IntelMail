#!/usr/bin/env node
/**
 * Publish one installer release to the public download repository.
 *
 * The updater reads latest.yml from GitHub Releases without a token, so the
 * public repository holds installers and metadata only; source stays private.
 * Run with GH_TOKEN set, or an existing Git credential for github.com.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const OWNER = "13075061852";
const REPO = "IntelMail-Release";
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const tag = `v${pkg.version}`;
const installer = `IntelMail Setup ${pkg.version}.exe`;

function token() {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN.trim();
  const filled = spawnSync("git", ["credential", "fill"], {
    input: "protocol=https\nhost=github.com\n\n",
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  const line = filled.stdout
    ?.split(/\r?\n/)
    .find((row) => row.startsWith("password="));
  if (!line) throw new Error("找不到 GitHub 凭据，请设置 GH_TOKEN");
  return line.slice("password=".length).trim();
}

async function api(path, init = {}) {
  const response = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token()}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "IntelMail-Release",
      ...(init.headers ?? {}),
    },
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `${init.method ?? "GET"} ${path} -> ${response.status} ${detail.slice(0, 300)}`,
    );
  }
  return response.status === 204 ? undefined : response.json();
}

async function upload(uploadUrl, name, file) {
  const curl = process.env.CURL || "curl";
  const response = join(
    mkdtempSync(join(tmpdir(), "intelmail-asset-")),
    "response.json",
  );
  // curl streams the file and keeps slow links from timing out mid-upload.
  const result = spawnSync(
    curl,
    [
      "-sS",
      "-X",
      "POST",
      "-H",
      `Authorization: Bearer ${token()}`,
      "-H",
      "Accept: application/vnd.github+json",
      "-H",
      "Content-Type: application/octet-stream",
      "-H",
      "User-Agent: IntelMail-Release",
      "--data-binary",
      `@${file}`,
      "--connect-timeout",
      "20",
      "--max-time",
      "1800",
      "--speed-limit",
      "10240",
      "--speed-time",
      "60",
      "--fail-with-body",
      "-o",
      response,
      `${uploadUrl.replace(/\{.*$/, "")}?name=${encodeURIComponent(name)}`,
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0)
    throw new Error(
      `上传 ${name} 失败：${result.stderr?.slice(0, 300) || result.status}`,
    );
  return JSON.parse(readFileSync(response, "utf8"));
}

const out =
  process.env.RELEASE_DIR || mkdtempSync(join(tmpdir(), "intelmail-publish-"));
if (!process.env.RELEASE_DIR) {
  console.log(`构建 ${tag} …`);
  const build = spawnSync(
    "npx",
    [
      "electron-builder",
      "--win",
      "nsis",
      "--x64",
      "--publish",
      "never",
      "--config.electronDist=node_modules/electron/dist",
      `--config.directories.output=${out}`,
    ],
    { stdio: "inherit", shell: true },
  );
  if (build.status !== 0) throw new Error("打包失败，未上传任何文件");
}

const files = readdirSync(out);
const exe = join(out, installer);
const yml = join(out, "latest.yml");
if (!files.includes(installer) || !files.includes("latest.yml"))
  throw new Error(`打包产物不完整：${files.join(", ")}`);
const blockmap = join(out, `${installer}.blockmap`);
// The updater downloads exactly the file named in latest.yml, so keep both
// the asset name and the metadata path identical.
const published = readFileSync(yml, "utf8")
  .split(/\r?\n/)
  .find((line) => line.startsWith("path:"))
  ?.slice("path:".length)
  .trim();
if (!published) throw new Error("latest.yml 缺少安装包文件名");

let release;
try {
  release = await api(`/repos/${OWNER}/${REPO}/releases/tags/${tag}`);
} catch {
  // Tags live in the download repository; point them at its own branch.
  const repo = await api(`/repos/${OWNER}/${REPO}`);
  release = await api(`/repos/${OWNER}/${REPO}/releases`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      tag_name: tag,
      target_commitish: repo.default_branch,
      name: `IntelMail ${tag}`,
      draft: false,
      prerelease: false,
    }),
  });
  console.log(`已创建发布 ${release.html_url}`);
}

const existing = new Map(
  (release.assets ?? []).map((asset) => [asset.name, asset]),
);
const uploads = [
  [published, exe],
  ["latest.yml", yml],
  [`${published}.blockmap`, blockmap],
].filter(([, file]) => statSync(file).size > 0);
for (const [name, file] of uploads) {
  const asset = existing.get(name);
  // Metadata must always match the current build, so replace it in place.
  const replace = name === "latest.yml";
  if (asset && !replace) {
    console.log(`已存在，跳过 ${name}`);
    continue;
  }
  if (asset) {
    await api(`/repos/${OWNER}/${REPO}/releases/assets/${asset.id}`, {
      method: "DELETE",
    });
  }
  console.log(`上传 ${name} …`);
  await upload(release.upload_url, name, file);
}

const hash = createHash("sha256").update(readFileSync(exe)).digest("hex");
console.log(`完成：https://github.com/${OWNER}/${REPO}/releases/tag/${tag}`);
console.log(`安装包 SHA-256：${hash}`);
