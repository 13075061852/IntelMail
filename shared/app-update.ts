import { load } from "cheerio/slim";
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
  | "installing"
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
  downloadSize?: number;
  failedAction?: "check" | "download" | "install";
  progress?: AppUpdateProgress;
  checkedAt?: string;
  error?: string;
};

const targetVersion = z.string().min(1).max(128);
export const appUpdateActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("check") }).strict(),
  z.object({ type: z.literal("download"), version: targetVersion }).strict(),
  z.object({ type: z.literal("install"), version: targetVersion }).strict(),
  z.object({ type: z.literal("open-releases") }).strict(),
]);

export type AppUpdateAction = z.infer<typeof appUpdateActionSchema>;

// GitHub's Atom feed supplies HTML, while latest.yml normally contains Markdown.
// Keep structure as plain text. No remote markup, links or media enter the DOM.
function noteText(raw: string): string {
  const input = raw.slice(0, 32_768);
  const $ = load(input, {}, false);
  $("script, style, iframe, svg, template, noscript, img").remove();
  $("br").replaceWith("\n");
  $("li").prepend("\n- ");
  $("p, div, h1, h2, h3, h4, h5, h6, li, tr, pre").after("\n");
  return $.root()
    .text()
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) =>
      line
        .trim()
        .replace(/^#{1,6}\s+/, "")
        .replace(/^[-*+•]\s+/, "• ")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/[ \t\u00a0]+/g, " ")
        .trim(),
    )
    .filter(
      (line) => line && line !== "-" && line !== "•" && line !== "No content.",
    )
    .join("\n");
}

export function normalizeReleaseNotes(raw: unknown): string | undefined {
  const parts = Array.isArray(raw) ? raw.slice(0, 30) : [raw];
  const lines: string[] = [];
  for (const item of parts) {
    if (typeof item === "string") lines.push(noteText(item));
    else if (
      item &&
      typeof item === "object" &&
      typeof item.note === "string"
    ) {
      const text = noteText(item.note);
      if (!text) continue;
      const version =
        typeof item.version === "string"
          ? item.version.replace(/^v/, "").slice(0, 128)
          : "";
      lines.push(version ? `v${version}：${text}` : text);
    }
  }
  const text = lines.filter(Boolean).join("\n");
  if (!text || text === "可通过软件更新或下载 Windows 安装包升级。")
    return undefined;
  return text.length > 5000 ? text.slice(0, 4999) + "…" : text;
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
  if (
    /ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ERR_NETWORK|ERR_INTERNET|net::/i.test(
      raw,
    )
  ) {
    return "无法连接 GitHub 更新服务器，请检查网络或系统代理后重试。";
  }
  return (
    raw
      .replace(/^Error:\s*/i, "")
      .trim()
      .slice(0, 300) || "检查或下载更新失败，请稍后重试。"
  );
}
