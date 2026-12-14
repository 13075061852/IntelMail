import {
  ArrowUpCircle,
  CheckCircle2,
  CircleAlert,
  Download,
  ExternalLink,
  RefreshCw,
  RotateCw,
} from "lucide-react";
import type { AppUpdateState } from "../../../shared/app-update";
import { Dialog } from "../../components/Dialog";
import { useUpdates } from "./UpdateCenter";
import {
  formatBytes,
  ReleaseNotes,
  UpdateProgress,
  versionLabel,
} from "./UpdateDetails";

function presentation(state: AppUpdateState) {
  switch (state.phase) {
    case "downloading":
      return {
        title: "正在后台下载",
        shortcut: "正在下载",
        Icon: Download,
        help: "下载期间可以继续工作，请保持 IntelMail 运行。",
      };
    case "downloaded":
      return {
        title: "更新已下载",
        shortcut: "安装更新",
        Icon: CheckCircle2,
        help: "安装时会重启 IntelMail，请先保存正在编辑的内容。",
      };
    case "error":
      return {
        title:
          state.failedAction === "install" ? "无法安装更新" : "更新下载失败",
        shortcut: "更新遇到问题",
        Icon: CircleAlert,
        help: "",
      };
    default:
      return {
        title: "发现新版本",
        shortcut: "有新版本",
        Icon: ArrowUpCircle,
        help: "下载将在后台进行，完成后会询问你是否安装。",
      };
  }
}

/** Opens the current offer or progress without navigating away from an editor. */
export function UpdateShortcut() {
  const { state, hasNotice, show } = useUpdates();
  if (!state || !hasNotice) return null;
  const { shortcut, Icon } = presentation(state);
  const progress = state.phase === "downloading" && state.progress;
  const detail = progress
    ? Math.floor(progress.percent) + "%"
    : versionLabel(state.availableVersion);
  const title = shortcut + " · " + detail;
  return (
    <button
      type="button"
      className={"nav-item update-shortcut is-" + state.phase}
      aria-label={title}
      title={title}
      onClick={show}
    >
      <Icon size={18} aria-hidden="true" />
      <span>{shortcut}</span>
      <b>{detail}</b>
      {progress && (
        <i aria-hidden="true" style={{ width: progress.percent + "%" }} />
      )}
    </button>
  );
}

function formatDate(raw?: string) {
  const date = raw && new Date(raw);
  return date && Number.isFinite(date.getTime())
    ? date.toLocaleDateString("zh-CN", {
        year: "numeric",
        month: "long",
        day: "numeric",
      })
    : "";
}

export function UpdatePrompt() {
  const {
    state,
    showing,
    error,
    busy,
    dismiss,
    download,
    install,
    openReleases,
    check,
  } = useUpdates();
  if (!state || !showing) return null;
  const { title, Icon, help } = presentation(state);
  const ready = state.phase === "downloaded";
  const transferring = state.phase === "downloading";
  const recheck = state.failedAction === "install";
  const metadata = [
    "当前版本 " + versionLabel(state.currentVersion),
    formatDate(state.releaseDate),
    state.downloadSize && formatBytes(state.downloadSize),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Dialog
      title={title}
      close={dismiss}
      className={"update-prompt is-" + state.phase}
    >
      <div className="update-target">
        <span className="update-symbol">
          <Icon size={24} aria-hidden="true" />
        </span>
        <div>
          <strong>IntelMail {versionLabel(state.availableVersion)}</strong>
          <p>{metadata}</p>
        </div>
      </div>
      <ReleaseNotes text={state.releaseNotes} />
      {transferring && <UpdateProgress progress={state.progress} />}
      {error ? (
        <div className="update-error" role="alert">
          {error}
        </div>
      ) : (
        <p className="update-hint">{help}</p>
      )}
      <footer className="dialog-footer">
        <button
          type="button"
          className="update-external"
          disabled={busy}
          onClick={openReleases}
        >
          <ExternalLink size={14} aria-hidden="true" />
          发布页
        </button>
        <button type="button" className="button" onClick={dismiss}>
          {transferring ? "继续在后台下载" : ready ? "稍后安装" : "稍后再说"}
        </button>
        {!transferring && (
          <button
            type="button"
            className="button primary"
            disabled={busy}
            onClick={ready ? install : recheck ? check : download}
          >
            {ready ? (
              <RotateCw size={15} aria-hidden="true" />
            ) : recheck ? (
              <RefreshCw size={15} aria-hidden="true" />
            ) : (
              <Download size={15} aria-hidden="true" />
            )}
            {ready
              ? "立即重启并安装"
              : recheck
                ? "重新检查"
                : state.failedAction === "download"
                  ? "重试下载"
                  : "立即下载"}
          </button>
        )}
      </footer>
    </Dialog>
  );
}
