import assert from "node:assert/strict";
import { readFileSync, readdirSync, lstatSync } from "node:fs";
import { join, normalize, relative, resolve } from "node:path";
import { extractFile, listPackage, statFile } from "@electron/asar";

const slash = (path: string) => path.replaceAll("\\", "/");
const appDirs = ["dist", "dist-electron", "build"];
export function verifyPackage(folder: string) {
  const root = resolve(folder, "win-unpacked");
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  const binary = join(root, manifest.productName + ".exe");
  assert.ok(lstatSync(binary).isFile(), "目录版桌面程序缺失");
  const archive = join(root, "resources", "app.asar");
  const saved = JSON.parse(
    extractFile(archive, "package.json").toString("utf8"),
  );
  for (const key of ["name", "version", "main"])
    assert.equal(saved[key], manifest[key], "桌面包元数据不一致 " + key);
  const actual = listPackage(archive, { isPack: false })
    .map((name) => slash(name).replace(/^\//, ""))
    .filter((name) => {
      if (
        name === "package.json" ||
        name === "node_modules" ||
        name.startsWith("node_modules/")
      )
        return false;
      assert.ok(
        appDirs.includes(name.split("/")[0]),
        "安装包中存在意外文件 " + name,
      );
      return !("files" in statFile(archive, normalize(name)));
    })
    .sort();
  const expected = appDirs
    .flatMap((dir) =>
      readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) =>
          slash(relative(process.cwd(), join(entry.parentPath, entry.name))),
        ),
    )
    .sort();
  const wanted = new Set(expected),
    packed = new Set(actual);
  assert.ok(
    wanted.has(manifest.main) && wanted.has("dist/index.html"),
    "需要先完成构建",
  );
  assert.deepEqual(
    {
      missing: expected.filter((file) => !packed.has(file)),
      extra: actual.filter((file) => !wanted.has(file)),
    },
    { missing: [], extra: [] },
    "安装包与干净构建文件清单不符",
  );
  for (const file of expected) {
    assert.ok(
      extractFile(archive, normalize(file)).equals(readFileSync(file)),
      "安装包与工作区编译产物内容不符 " + file,
    );
  }
  console.log(
    "核对安装包通过，已逐文件比对 " + expected.length + " 项应用资源",
  );
  return binary;
}
