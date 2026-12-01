import { z } from "zod";

export const UPDATE_REPO_OWNER = "13075061852";
export const UPDATE_REPO_NAME = "IntelMail";
export const UPDATE_RELEASES_URL = `https://github.com/${UPDATE_REPO_OWNER}/${UPDATE_REPO_NAME}/releases`;

export type AppUpdatePhase =
  | "unsupported"
  | "idle"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "downloaded"
  | "error";

export type AppUpdateProgress = {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
};

export type AppUpdateState = {
  currentVersion: string;
  supported: boolean;
  phase: AppUpdatePhase;
  autoCheck: boolean;
  availableVersion?: string;
  releaseDate?: string;
  releaseNotes?: string;
  progress?: AppUpdateProgress;
  checkedAt?: string;
  error?: string;
};

export const appUpdateActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("check") }).strict(),
  z.object({ type: z.literal("download") }).strict(),
  z.object({ type: z.literal("install") }).strict(),
  z.object({ type: z.literal("open-releases") }).strict(),
]);

export type AppUpdateAction = z.infer<typeof appUpdateActionSchema>;

export function normalizeReleaseNotes(raw: unknown): string | undefined {
  if (typeof raw === "string") {
    const cleaned = raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    return cleaned ? cleaned.slice(0, 1200) : undefined;
  }
  if (Array.isArray(raw)) {
    const joined = raw
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object" && "note" in item && typeof item.note === "string") {
          const version = "version" in item && typeof item.version === "string" ? `v${item.version}：` : "";
          return `${version}${item.note}`;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
    return normalizeReleaseNotes(joined);
  }
  return undefined;
}

export function describeUpdateError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  if (/cannot find latest\.yml/i.test(raw)) {
    return "已访问到 GitHub 最新 Release，但缺少 latest.yml 更新元数据，请使用最新版发布脚本重新发布一次新版本。";
  }
  if (/404|not found|no published versions/i.test(raw)) {
    return "未找到可用的发布版本，请确认 GitHub 仓库已发布正式 Release。";
  }
  if (/sha512|checksum|signature|integrity/i.test(raw)) {
    return "安装包完整性校验失败，已中止更新，请稍后重试。";
  }
  if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ERR_NETWORK|ERR_INTERNET|net::/i.test(raw)) {
    return "无法连接 GitHub 更新服务器，请检查网络或系统代理后重试。";
  }
  return raw.replace(/^Error:\s*/i, "").trim().slice(0, 300) || "检查或下载更新失败，请稍后重试。";
}
