import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { releaseCommit, verifiedByCI } from "./release/ci.mts";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const { owner, repo } = pkg.build.publish[0];
const repository = owner + "/" + repo;
const commit = releaseCommit(repository);
const token = process.env.GH_TOKEN?.trim();
assert.ok(token, "需要设置 GH_TOKEN");
if (!(await verifiedByCI(repository, commit, token))) {
  console.log("没有可复用的 CI 结果，使用本次编译产物补跑验证");
  const env = { ...process.env };
  for (const key of [
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "CSC_LINK",
    "CSC_KEY_PASSWORD",
  ])
    delete env[key];
  assert.ok(env.npm_execpath, "请通过 npm run release:ci 运行");
  execFileSync(process.execPath, [env.npm_execpath, "run", "validate:built"], {
    stdio: "inherit",
    env,
  });
}
assert.equal(releaseCommit(repository), commit, "验证期间提交发生变化");
