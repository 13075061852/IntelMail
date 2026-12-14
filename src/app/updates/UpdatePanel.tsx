import { ArrowUpCircle, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import type { AppUpdateState } from "../../../shared/app-update";
import { isDesktop } from "../../bridge";
import { useUpdates } from "./UpdateCenter";
import { UpdateProgress, versionLabel } from "./UpdateDetails";

function phaseSummary(state: AppUpdateState): string {
  const version = versionLabel(state.availableVersion);
  switch (state.phase) {
    case "unsupported":
      return isDesktop
        ? "开发模式不提供应用内更新"
        : "浏览器预览不支持应用内更新";
    case "checking":
      return "正在检查新版本…";
    case "available":
      return "发现新版本 " + version + "，可查看更新内容并选择下载";
    case "not-available":
      return "当前已是最新版本";
    case "downloading":
      return "正在后台下载 " + version;
    case "downloaded":
      return version + " 已下载，可选择重启并安装";
    case "installing":
      return "正在准备重启并安装更新…";
    case "error":
      return state.failedAction === "install"
        ? "安装更新失败"
        : state.failedAction === "download"
          ? "下载更新失败"
          : "检查更新失败";
    default:
      return "启动后自动检查更新，由你决定何时下载和安装";
  }
}

export function UpdatePanel() {
  const { state, busy, error, hasNotice, check, show, openReleases } =
    useUpdates();
  const checking = state?.phase === "checking";
  const downloading = state?.phase === "downloading";
  const installing = state?.phase === "installing";
  return (
    <section
      className="settings-section update-panel"
      role="region"
      aria-label="软件更新"
    >
      <div className="section-title">
        <span className="section-title-group">
          <ArrowUpCircle size={18} aria-hidden="true" />
          <h2>软件更新</h2>
        </span>
        <span className="update-version-badge">
          {versionLabel(state?.currentVersion)}
        </span>
      </div>
      <div className="save-state" role="status">
        {state ? phaseSummary(state) : "正在读取版本信息…"}
        {state?.checkedAt && !checking && !downloading && !installing && (
          <span>
            {" "}
            · 上次检查{" "}
            {new Date(state.checkedAt).toLocaleTimeString("zh-CN", {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </span>
        )}
      </div>
      {downloading && <UpdateProgress progress={state.progress} />}
      <div className="action-row">
        {hasNotice && (
          <button
            type="button"
            className="button primary"
            disabled={busy}
            onClick={show}
          >
            {downloading
              ? "查看进度"
              : state?.phase === "downloaded"
                ? "安装更新"
                : "查看更新"}
          </button>
        )}
        {!downloading && state?.phase !== "downloaded" && (
          <button
            type="button"
            className="button"
            disabled={
              busy ||
              state?.supported === false ||
              (!state && !error) ||
              checking ||
              installing
            }
            onClick={check}
          >
            {checking || installing ? (
              <Loader2 size={14} className="spin" aria-hidden="true" />
            ) : (
              <RefreshCw size={14} aria-hidden="true" />
            )}
            检查更新
          </button>
        )}
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={openReleases}
          title="打开 GitHub Release 页面"
        >
          <ExternalLink size={14} aria-hidden="true" />
          发布页
        </button>
      </div>
      {error && (
        <div role="alert" className="warning">
          {error}
        </div>
      )}
    </section>
  );
}
