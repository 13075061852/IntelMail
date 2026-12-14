import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  realpathSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const destination = join(root, "dist-electron");

function filesIn(folder) {
  const found = [];
  for (const entry of readdirSync(folder, {
    recursive: true,
    withFileTypes: true,
  })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink())
      throw new Error("构建目录不能包含符号链接 " + path);
    if (entry.isFile())
      found.push(relative(folder, path).replaceAll("\\", "/"));
  }
  return found.sort();
}
function checkTree(folder) {
  const expected = ["electron", "shared"]
    .flatMap((dir) =>
      filesIn(join(root, dir))
        .filter(
          (file) => /\.(?:c|m)?ts$/.test(file) && !/\.d\.[cm]?ts$/.test(file),
        )
        .map((file) => dir + "/" + file.replace(/ts$/, "js")),
    )
    .sort();
  const built = filesIn(folder);
  if (JSON.stringify(expected) !== JSON.stringify(built)) {
    const missing = expected.filter((path) => !built.includes(path));
    const extra = built.filter((path) => !expected.includes(path));
    throw new Error("桌面模块不匹配 " + JSON.stringify({ missing, extra }));
  }
  console.log("核对桌面编译产物通过，共 " + built.length + " 个模块");
}
function assertOutput(folder) {
  const actual = realpathSync(folder);
  if (
    actual !== resolve(folder) ||
    dirname(actual) !== root ||
    lstatSync(folder).isSymbolicLink() ||
    !(
      actual === destination ||
      /^\.intelmail-build-[\w-]+$/.test(basename(actual))
    )
  )
    throw new Error("拒绝操作构建目录之外的路径");
}
if (process.argv.includes("--check")) {
  assertOutput(destination);
  checkTree(destination);
} else {
  // Publish only a complete tree. Keep the last working build on a type error.
  const temporary = mkdtempSync(join(root, ".intelmail-build-"));
  const stage = join(temporary, "new");
  const old = join(temporary, "previous");
  let retain = false;
  try {
    const result = spawnSync(
      process.execPath,
      [
        join(root, "node_modules/typescript/bin/tsc"),
        "-p",
        "tsconfig.electron.json",
        "--outDir",
        stage,
        "--noEmitOnError",
      ],
      { cwd: root, stdio: "inherit" },
    );
    if (result.status !== 0)
      throw result.error ?? new Error("桌面编译失败，未替换原构建");
    checkTree(stage);
    if (existsSync(destination)) {
      assertOutput(destination);
      const unknown = filesIn(destination).filter(
        (name) => !/^(electron|shared)\/.+\.[cm]?js$/.test(name),
      );
      if (unknown.length)
        throw new Error(
          "构建目录存在非编译文件，请先移出 " + unknown.join(", "),
        );
      renameSync(destination, old);
    }
    try {
      renameSync(stage, destination);
    } catch (error) {
      if (existsSync(old)) {
        retain = true;
        renameSync(old, destination);
        retain = false;
      }
      throw error;
    }
  } finally {
    if (!retain) {
      assertOutput(temporary);
      rmSync(temporary, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
