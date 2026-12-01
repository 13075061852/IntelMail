#!/usr/bin/env node
/**
 * Publish one NSIS installer together with electron-updater metadata
 * (`latest.yml` and `.blockmap`) to the private GitHub repository.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const OWNER = "13075061852";
const REPO = "IntelMail";
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const tag = `v${pkg.version}`;
const assetName = `IntelMail-Setup-${pkg.version}-x64.exe`;
const blockmapName = `${assetName}.blockmap`;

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

async function upload(uploadUrl, name, file, contentType = "application/octet-stream") {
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
      `Content-Type: ${contentType}`,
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

function buildLatestYml(version, fileName, exeBuffer) {
  const sha512 = createHash("sha512").update(exeBuffer).digest("base64");
  const size = exeBuffer.length;
  const releaseDate = new Date().toISOString();
  return [
    `version: ${version}`,
    "files:",
    `  - url: ${fileName}`,
    `    sha512: ${sha512}`,
    `    size: ${size}`,
    `path: ${fileName}`,
    `sha512: ${sha512}`,
    `releaseDate: '${releaseDate}'`,
    "",
  ].join("\n");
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

const filesInOut = readdirSync(out);
const installerFile = filesInOut.includes(assetName)
  ? assetName
  : `IntelMail Setup ${pkg.version}.exe`;
const exe = join(out, installerFile);
if (!existsSync(exe)) throw new Error(`未找到安装包 ${assetName}`);
if (statSync(exe).size === 0) throw new Error("安装包为空，未上传");

const exeBuffer = readFileSync(exe);
const latestYmlPath = join(out, "latest.yml");
if (!existsSync(latestYmlPath)) {
  writeFileSync(latestYmlPath, buildLatestYml(pkg.version, assetName, exeBuffer), "utf8");
}

const blockmapPath = join(
  out,
  existsSync(join(out, blockmapName))
    ? blockmapName
    : `${installerFile}.blockmap`,
);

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
      body: "支持应用内自动更新，也可手动下载安装包覆盖安装。",
    }),
  });
  console.log(`已创建发布 ${release.html_url}`);
}

const existing = new Map(
  (release.assets ?? []).map((asset) => [asset.name, asset]),
);

const assetsToUpload = [
  { name: assetName, path: exe, contentType: "application/octet-stream", replace: false },
  ...(existsSync(blockmapPath)
    ? [{ name: blockmapName, path: blockmapPath, contentType: "application/octet-stream", replace: false }]
    : []),
  { name: "latest.yml", path: latestYmlPath, contentType: "text/yaml", replace: true },
];

for (const item of assetsToUpload) {
  const prev = existing.get(item.name);
  if (prev && item.replace) {
    await api(`/repos/${OWNER}/${REPO}/releases/assets/${prev.id}`, {
      method: "DELETE",
    });
  } else if (prev) {
    console.log(`已存在，跳过 ${item.name}`);
    continue;
  }
  console.log(`上传 ${item.name} …`);
  await upload(release.upload_url, item.name, item.path, item.contentType);
}

// Keep GitHub downloads unambiguous: once the new installer is available,
// remove installer assets from older releases while preserving their tags and notes.
const releases = await api(`/repos/${OWNER}/${REPO}/releases?per_page=100`);
for (const older of releases) {
  if (older.id === release.id) continue;
  for (const asset of older.assets ?? []) {
    if (/^(?:IntelMail-Setup-.*-x64\.exe(?:\.blockmap)?|latest\.yml)$/i.test(asset.name)) {
      await api(`/repos/${OWNER}/${REPO}/releases/assets/${asset.id}`, {
        method: "DELETE",
      });
      console.log(`已移除旧发布文件 ${asset.name}`);
    }
  }
}
const hash = createHash("sha256").update(exeBuffer).digest("hex");
console.log(`完成：https://github.com/${OWNER}/${REPO}/releases/tag/${tag}`);
console.log(`安装包 SHA-256：${hash}`);
