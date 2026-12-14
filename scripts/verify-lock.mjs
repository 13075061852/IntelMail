import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const pkg = read("package.json");
const { packages } = read("package-lock.json");
const root = packages[""];
assert.equal(root.version, pkg.version);
for (const group of ["dependencies", "devDependencies"])
  assert.deepEqual(root[group], pkg[group]);
let installed = 0,
  optional = 0;
for (const [path, record] of Object.entries(packages)) {
  if (!path) continue;
  const name = record.name ?? path.split("node_modules/").at(-1);
  const expected = name.split("/").at(-1) + "-" + record.version + ".tgz";
  assert.ok(
    record.resolved?.endsWith("/" + expected),
    path + " 版本和下载文件不匹配",
  );
  assert.ok(record.integrity, path + " 缺少完整性摘要");
  const manifest = join(path, "package.json");
  if (!existsSync(manifest) && record.optional) {
    optional++;
    continue;
  }
  const actual = read(manifest);
  assert.equal(actual.name, name, path + " 包名与锁文件不匹配");
  assert.equal(
    actual.version,
    record.version,
    path + " 本机安装版本与锁文件不匹配",
  );
  installed++;
}
console.log(
  "核对锁文件通过，已安装 " +
    installed +
    " 项，平台可选项未安装 " +
    optional +
    " 项",
);
