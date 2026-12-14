import type { AppUpdateProgress } from "../../../shared/app-update";

export function versionLabel(version?: string) {
  return version ? (/^\d/.test(version) ? "v" + version : version) : "…";
}

export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  if (bytes >= 1024) return (bytes / 1024).toFixed(0) + " KB";
  return bytes + " B";
}

export function UpdateProgress({ progress }: { progress?: AppUpdateProgress }) {
  const known = !!progress && (progress.total > 0 || progress.percent > 0);
  const percent = progress?.percent ?? 0;
  return (
    <div className="update-progress">
      <progress
        aria-label="更新下载进度"
        value={known ? percent : undefined}
        max={100}
      />
      <div className="update-progress-meta">
        <span>
          {percent >= 100
            ? "正在校验…"
            : known
              ? Math.floor(percent) + "%"
              : "准备下载…"}
        </span>
        {progress && (
          <span>
            {formatBytes(progress.transferred)}
            {progress.total > 0 && " / " + formatBytes(progress.total)}
            {progress.bytesPerSecond > 0 &&
              " · " + formatBytes(progress.bytesPerSecond) + "/s"}
          </span>
        )}
      </div>
    </div>
  );
}

export function ReleaseNotes({ text }: { text?: string }) {
  return (
    <section className="update-changes" aria-label="本次更新内容">
      <h3>本次更新</h3>
      {text ? (
        <ul>
          {text.split("\n").map((line, index) => (
            <li key={index}>{line.replace(/^[•-]\s+/, "")}</li>
          ))}
        </ul>
      ) : (
        <p>此版本暂未提供更新说明，可前往发布页查看详情。</p>
      )}
    </section>
  );
}
