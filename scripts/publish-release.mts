import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  releaseDirectory,
  readReleaseNotes,
  verifyArtifacts,
} from "./release/artifacts.mts";
import { verifyPackage } from "./release/package.mts";
import { verifyInstaller } from "./release/installer.mts";
import { uploadRelease } from "./release/upload.mts";
import { releaseCommit } from "./release/ci.mts";

const args = process.argv.slice(2);
if (
  args.length > 1 ||
  args.some(
    (value) => !["--verify", "--check", "--draft", "--publish"].includes(value),
  )
)
  throw new Error("请选择 --verify、--check、--draft 或 --publish");
const verify = args.includes("--verify"),
  check = args.includes("--check"),
  publish = args.includes("--publish");
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const tag = "v" + pkg.version;
const { owner, repo } = pkg.build.publish[0];
const repository = owner + "/" + repo;
const token = process.env.GH_TOKEN?.trim();
if (!verify && !check && !token)
  throw new Error("需要设置 GH_TOKEN。仅校验文件可运行 npm run release:verify");
if (
  !verify &&
  process.env.GITHUB_REF_TYPE === "tag" &&
  process.env.GITHUB_REF_NAME !== tag
)
  throw new Error("标签与打包版本不一致");
const notes = readReleaseNotes(pkg.version);
const commit = verify || check ? undefined : releaseCommit(repository);
const provided = process.env.RELEASE_DIR?.trim();
const temporary =
  provided || verify
    ? undefined
    : mkdtempSync(join(tmpdir(), "intelmail-publish-"));
const folder = temporary ?? releaseDirectory(provided);
try {
  await run();
} finally {
  // A dry run owns only the fresh mkdtemp directory, never RELEASE_DIR.
  if (check && temporary) {
    rmSync(temporary, { recursive: true, maxRetries: 5, retryDelay: 250 });
    console.log("已清理本次演练目录", temporary);
  }
}

async function run() {
  if (temporary) {
    console.log("构建目录 " + folder);
    const result = spawnSync(
      process.execPath,
      [
        "node_modules/electron-builder/cli.js",
        "--win",
        "nsis",
        "--x64",
        "--publish",
        "never",
        "--config.electronDist=node_modules/electron/dist",
        "--config.directories.output=" + folder,
      ],
      { stdio: "inherit" },
    );
    if (result.status !== 0)
      throw result.error ?? new Error("安装包构建失败，未上传文件");
  }
  const assets = verifyArtifacts(folder, pkg.version, notes);
  for (const asset of assets) console.log(asset.name, asset.size, asset.digest);
  if (verify) return;
  const binary = verifyPackage(folder);
  await verifyInstaller(folder, assets[0].path);
  const env = { ...process.env, INTELMAIL_TEST_EXECUTABLE: binary };
  const smoke = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "tests/desktop-smoke.mts",
      "--packaged",
      "--case=startup",
    ],
    { env, stdio: "inherit" },
  );
  if (smoke.status !== 0)
    throw smoke.error ?? new Error("目录版启动检查失败，未上传文件");
  if (check) return;
  assert.ok(token && commit);
  assert.equal(releaseCommit(repository), commit, "打包期间提交发生变化");
  const result = await uploadRelease({
    repo: repository,
    tag,
    commit,
    token,
    notes,
    publish,
    assets,
  });
  console.log(
    result.draft ? "已核对发布草稿" : "已核对正式版本",
    result.html_url,
  );
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        "### IntelMail " + tag + " · " + commit,
        "",
        "GitHub Release ID " + result.id,
        "",
        "| 文件 | 字节数 | SHA-256 |",
        "| --- | ---: | --- |",
        ...assets.map(
          (a) =>
            "| " + a.name + " | " + a.size + " | " + a.digest.slice(7) + " |",
        ),
        "",
      ].join("\n"),
    );
  }
}
