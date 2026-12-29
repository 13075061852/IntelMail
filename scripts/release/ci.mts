import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

export function releaseCommit(repo: string) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8" }).trim();
  const commit = git("rev-parse", "HEAD");
  assert.ok(
    !git("status", "--porcelain", "--untracked-files=normal"),
    "工作区有未提交的改动，不能将当前文件发布到已有提交",
  );
  if (process.env.GITHUB_ACTIONS) {
    assert.equal(commit, process.env.GITHUB_SHA, "工作区提交与标签不一致");
    assert.equal(repo, process.env.GITHUB_REPOSITORY, "发布仓库不匹配");
  }
  return commit;
}

const response = z.object({
  workflow_runs: z.array(
    z.object({
      id: z.number().int().positive(),
      event: z.string(),
      head_sha: z.string(),
      head_branch: z.string().nullable(),
      status: z.string(),
      conclusion: z.string().nullable(),
    }),
  ),
});

// Branch CI and the tag build usually run in parallel. A missing run needs
// local checks. An unsuccessful run must never be replaced by a local pass.
export async function verifiedByCI(
  repo: string,
  commit: string,
  token: string,
  request = fetch,
  wait = () => delay(10_000),
) {
  assert.match(repo, /^[\w.-]+\/[\w.-]+$/);
  assert.match(commit, /^[0-9a-f]{40}$/);
  assert.ok(token.trim(), "需要设置 GH_TOKEN");
  const url =
    "https://api.github.com/repos/" +
    repo +
    "/actions/workflows/ci.yml/runs?event=push&per_page=100&head_sha=" +
    commit;
  let lastId = 0;
  for (let poll = 0; poll < 90; poll++) {
    if (poll) await wait();
    const res = await request(url, {
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/vnd.github+json",
      },
      signal: AbortSignal.timeout(30_000),
      redirect: "error",
    });
    if (!res.ok) throw new Error("无法查询主分支 CI，HTTP " + res.status);
    const runs = response.parse(await res.json()).workflow_runs;
    const run = runs
      .filter(
        (r) =>
          r.head_sha === commit &&
          r.event === "push" &&
          (r.head_branch === "main" || r.head_branch === "master"),
      )
      .sort((a, b) => b.id - a.id)[0];
    if (!run && !lastId) return false;
    assert.ok(run && run.id >= lastId, "待核对的 CI 记录已变更或丢失");
    if (run.status === "completed") {
      assert.equal(
        run.conclusion,
        "success",
        "主分支 CI 未通过，请检查运行 " + run.id,
      );
      console.log("复用同一提交已通过的主分支 CI", commit, run.id);
      return true;
    }
    if (lastId !== run.id) console.log("等待同一提交的主分支 CI", run.id);
    lastId = run.id;
  }
  throw new Error("等待主分支 CI 超时，未上传发布文件");
}
