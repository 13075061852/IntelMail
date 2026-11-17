#!/usr/bin/env node
/**
 * Publish one installer to the private GitHub repository.
 *
 * The app no longer checks for updates itself: users download the installer
 * from this release page and install it over the previous version, so no
 * update metadata is generated or uploaded.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const OWNER = "13075061852";
const REPO = "IntelMail";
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
  const response = join(
    mkdtempSync(join(tmpdir(), "intelmail-asset-")),
    "response.json",
  );
  // curl streams the file and keeps slow links from timing out mid-upload.
  const result = spawnSync(
    process.env.CURL || "curl",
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

const exe = join(out, installer);
if (!readdirSync(out).includes(installer))
  throw new Error(`未找到安装包 ${installer}`);
if (statSync(exe).size === 0) throw new Error("安装包为空，未上传");

let release;
try {
  release = await api(`/repos/${OWNER}/${REPO}/releases/tags/${tag}`);
} catch {
  release = await api(`/repos/${OWNER}/${REPO}/releases`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      tag_name: tag,
      target_commitish: "main",
      name: `IntelMail ${tag}`,
      draft: false,
      prerelease: false,
      body: "下载 IntelMail 安装包，运行后覆盖安装即可完成更新。",
    }),
  });
  console.log(`已创建发布 ${release.html_url}`);
}

const existing = new Map(
  (release.assets ?? []).map((asset) => [asset.name, asset]),
);
const assetName = `IntelMail-Setup-${pkg.version}-x64.exe`;
if (!existing.has(assetName)) {
  console.log(`上传 ${assetName} …`);
  await upload(release.upload_url, assetName, exe);
} else {
  console.log(`已存在，跳过 ${assetName}`);
}

// Keep GitHub downloads unambiguous: once the new installer is available,
// remove installer assets from older releases while preserving their tags and notes.
const releases = await api(`/repos/${OWNER}/${REPO}/releases?per_page=100`);
for (const older of releases) {
  if (older.id === release.id) continue;
  for (const asset of older.assets ?? []) {
    if (/^IntelMail-Setup-.*-x64\.exe$/i.test(asset.name)) {
      await api(`/repos/${OWNER}/${REPO}/releases/assets/${asset.id}`, {
        method: "DELETE",
      });
      console.log(`已移除旧安装包 ${asset.name}`);
    }
  }
}
const hash = createHash("sha256").update(readFileSync(exe)).digest("hex");
console.log(`完成：https://github.com/${OWNER}/${REPO}/releases/tag/${tag}`);
console.log(`安装包 SHA-256：${hash}`);
