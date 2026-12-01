import { useEffect, useState } from "react";
import { ArrowUpCircle, Download, ExternalLink, Loader2, RefreshCw, RotateCw } from "lucide-react";
import type { AppUpdateAction, AppUpdateState } from "../shared/app-update";
import { displayError } from "../shared/error-text";
import { api, isDesktop } from "./bridge";

export function useAppUpdate() {
  const [state, setState] = useState<AppUpdateState>();
  useEffect(() => {
    let live = true;
    void api
      .getAppUpdate()
      .then((next) => {
        if (live) setState(next);
      })
      .catch(() => {});
    const off = api.onAppUpdate((next) => {
      if (live) setState(next);
    });
    return () => {
      live = false;
      off();
    };
  }, []);
  return state;
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function phaseSummary(state: AppUpdateState): string {
  switch (state.phase) {
    case "unsupported":
      return isDesktop
        ? "开发运行模式，打包安装后可应用内自动更新"
        : "浏览器预览不支持自动更新";
    case "checking":
      return "正在检查新版本…";
    case "available":
      return `发现新版本 v${state.availableVersion ?? ""}`;
    case "not-available":
      return "当前已是最新版本";
    case "downloading":
      return `正在下载 v${state.availableVersion ?? ""}…`;
    case "downloaded":
      return `v${state.availableVersion ?? ""} 已下载，重启后完成安装`;
    case "error":
      return "检查或下载更新失败";
    default:
      return "就绪，启动后会自动在后台检查更新";
  }
}

export function UpdatePanel() {
  const pushed = useAppUpdate();
  const [localState, setLocalState] = useState<AppUpdateState>();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");

  const state = pushed ?? localState;

  async function run(action: AppUpdateAction) {
    setBusy(true);
    setActionError("");
    try {
      const next = await api.appUpdateAction(action);
      setLocalState(next);
    } catch (error) {
      setActionError(displayError(error instanceof Error ? error.message : String(error)));
    } finally {
      setBusy(false);
    }
  }

  const versionText = state?.currentVersion
    ? state.currentVersion.startsWith("v") || !/^\d/.test(state.currentVersion)
      ? state.currentVersion
      : `v${state.currentVersion}`
    : "…";
  const checking = state?.phase === "checking";
  const downloading = state?.phase === "downloading";
  const available = state?.phase === "available";
  const downloaded = state?.phase === "downloaded";
  const errorText = actionError || state?.error || "";

  return (
    <section className="settings-section update-panel">
      <div className="section-title">
        <span className="section-title-group">
          <ArrowUpCircle size={18} aria-hidden="true" />
          <h2>软件更新</h2>
        </span>
        <span className="update-version-badge">{versionText}</span>
      </div>
      <div className="save-state">
        {state ? phaseSummary(state) : "正在读取版本信息…"}
        {state?.checkedAt && !checking && !downloading && (
          <span> · 上次检查 {new Date(state.checkedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}</span>
        )}
      </div>

      {state?.releaseNotes && (available || downloaded) && (
        <p className="update-notes">{state.releaseNotes}</p>
      )}

      {downloading && state?.progress && (
        <div className="update-progress" role="status">
          <div className="update-progress-track" aria-hidden="true">
            <div
              className="update-progress-fill"
              style={{ width: `${Math.min(100, Math.max(0, state.progress.percent))}%` }}
            />
          </div>
          <div className="update-progress-meta">
            <span>{Math.round(state.progress.percent)}%</span>
            <span>
              {formatBytes(state.progress.transferred)}
              {state.progress.total > 0 ? ` / ${formatBytes(state.progress.total)}` : ""}
              {state.progress.bytesPerSecond > 0 ? ` · ${formatBytes(state.progress.bytesPerSecond)}/s` : ""}
            </span>
          </div>
        </div>
      )}

      <div className="action-row">
        {downloaded ? (
          <button
            type="button"
            className="button primary"
            disabled={busy}
            onClick={() => void run({ type: "install" })}
          >
            <RotateCw size={14} aria-hidden="true" />
            立即重启并安装
          </button>
        ) : available ? (
          <button
            type="button"
            className="button primary"
            disabled={busy || downloading}
            onClick={() => void run({ type: "download" })}
          >
            <Download size={14} aria-hidden="true" />
            下载 v{state.availableVersion}
          </button>
        ) : (
          <button
            type="button"
            className="button"
            disabled={busy || !state?.supported || checking || downloading}
            onClick={() => void run({ type: "check" })}
          >
            {checking ? (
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
          onClick={() => void run({ type: "open-releases" })}
          title="打开 GitHub Release 页面"
        >
          <ExternalLink size={14} aria-hidden="true" />
          发布页
        </button>
      </div>

      {errorText && (
        <div role="alert" className="warning">
          {errorText}
        </div>
      )}
    </section>
  );
}
