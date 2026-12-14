import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AppState } from "../../shared/domain.js";
import { exportBusiness, parseBusiness } from "../../shared/backup.js";

// Bound the memory required for one JSON parse. The export path uses the same
// limit and schema, and never replaces a known-good file on validation failure.
export const backupByteLimit = 256 * 1024 * 1024;
function checkSize(size: number) {
  if (size > backupByteLimit)
    throw new Error(
      "单个业务备份超过 256 MiB。请保留原工作区和完整数据库，切勿分批覆盖恢复。",
    );
}
export function decodeBackup(contents: string) {
  checkSize(Buffer.byteLength(contents));
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("备份不是完整的 JSON 文件，请重新选择");
  }
  return parseBusiness(parsed);
}
export async function readBackupFile(path: string) {
  checkSize((await stat(path)).size);
  return decodeBackup(await readFile(path, "utf8"));
}
function encodeBackup(state: AppState) {
  if (state.demo) throw new Error("请先退出示例空间再导出");
  const data = JSON.stringify(exportBusiness(state));
  checkSize(Buffer.byteLength(data));
  return data;
}

// Recovery must not yield between the last snapshot and the SQLite replacement.
export function saveRecoveryCopy(path: string, state: AppState) {
  const data = encodeBackup(state);
  const temp = join(dirname(path), ".intelmail-" + randomUUID() + ".tmp");
  try {
    writeFileSync(temp, data, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    decodeBackup(readFileSync(temp, "utf8"));
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export async function writeBackupFile(path: string, state: AppState) {
  const data = encodeBackup(state);
  const temp = join(dirname(path), ".intelmail-" + randomUUID() + ".tmp");
  try {
    await writeFile(temp, data, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    await readBackupFile(temp);
    await rename(temp, path);
  } finally {
    await unlink(temp).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
  }
}
