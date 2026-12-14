import { leaveWindowSafely } from "../../app/UnsavedChanges";
import { useEffect, useState } from "react";
import { Database } from "lucide-react";
import { api, isDesktop } from "../../bridge";
import { Dialog } from "../../components/Dialog";
import type { BackupPreview } from "../../../shared/backup";
import type {
  ImportStatus,
  WorkspaceRequest,
} from "../../../shared/workspace-api";
import type { AppState, Command } from "../../../shared/domain";

export function WorkspacePanel({
  state,
  command,
}: {
  state: AppState;
  command: (command: Command) => Promise<boolean>;
}) {
  const [status, setStatus] = useState<ImportStatus>();
  const [preview, setPreview] = useState<BackupPreview>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!isDesktop) return;
    let live = true;
    const load = () =>
      void api
        .workspace({ type: "import-status" })
        .then((r) => {
          if (live) setStatus(r.importStatus);
        })
        .catch(() => {});
    load();
    const off = api.onChange(load);
    return () => {
      live = false;
      off();
    };
  }, []);
  async function run(request: WorkspaceRequest) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await api.workspace(request);
      if (result.canceled) return;
      if (result.importStatus) setStatus(result.importStatus);
      if (result.preview) setPreview(result.preview);
      if (request.type === "export")
        setMessage("业务备份已导出，并通过恢复校验");
      if (request.type === "backup-restore") {
        setPreview(undefined);
        setMessage("已恢复，开发信和订阅感谢信均已暂停");
        location.reload();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-section workspace-panel">
      <div className="section-title workspace-panel-header">
        <span className="section-title-group">
          <Database size={18} aria-hidden="true" />
          <h2>工作区数据</h2>
        </span>
        <div className="action-row workspace-panel-actions">
          <button
            type="button"
            className="button"
            disabled={busy || !isDesktop || state.demo}
            onClick={() => void run({ type: "export" })}
          >
            导出业务备份
          </button>
          <button
            type="button"
            className="button"
            disabled={busy || !isDesktop || state.demo}
            onClick={() => void run({ type: "backup-preview" })}
          >
            恢复备份
          </button>
        </div>
      </div>
      {message && (
        <div role="status" className="save-state workspace-panel-feedback">
          {message}
        </div>
      )}
      {error && (
        <div role="alert" className="warning workspace-panel-feedback">
          {error}
        </div>
      )}
      {status?.path && (
        <div className="workspace-import">
          <div className="workspace-import-row">
            <div className="workspace-import-meta">
              <strong>名单同步</strong>
              <div className="file-path" title={status.path}>
                {status.path}
              </div>
              <div className="save-state">
                {status.running
                  ? "同步中"
                  : status.paused
                    ? "已暂停"
                    : "监控中"}
                {status.lastAt &&
                  ` · ${new Date(status.lastAt).toLocaleString()} · 新增 ${status.added ?? 0}`}
              </div>
            </div>
            <div className="action-row workspace-import-actions">
              {(
                ["retry", status.paused ? "resume" : "pause", "remove"] as const
              ).map((action) => (
                <button
                  type="button"
                  className="button"
                  key={action}
                  disabled={busy || status.running}
                  onClick={() => void run({ type: "import-control", action })}
                >
                  {
                    {
                      retry: status.paused ? "仅同步一次" : "立即同步",
                      resume: "恢复",
                      pause: "暂停",
                      remove: "取消监控",
                    }[action]
                  }
                </button>
              ))}
            </div>
          </div>
          {status.error && (
            <div className="warning" role="alert">
              {status.error}
            </div>
          )}
        </div>
      )}
      {!!state.contactRules?.length && (
        <details className="workspace-import">
          <summary>禁止联系名单 · {state.contactRules.length}</summary>
          {state.contactRules.map((rule) => (
            <div className="mail-connection-row" key={rule.email}>
              <span>
                {rule.email} ·{" "}
                {
                  { manual: "手动禁止", unsubscribe: "退订", bounce: "退信" }[
                    rule.reason
                  ]
                }
              </span>
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  if (window.confirm(`解除 ${rule.email} 的联系限制？`))
                    void command({
                      type: "contact-rule",
                      ...rule,
                      remove: true,
                    });
                }}
              >
                解除限制
              </button>
            </div>
          ))}
        </details>
      )}
      {preview && (
        <Dialog
          title="确认恢复业务数据"
          close={() => {
            if (!busy) setPreview(undefined);
          }}
        >
          <p>
            {new Date(preview.createdAt).toLocaleString()} · {preview.customers}{" "}
            位客户 · {preview.messages} 条发送记录
          </p>
          <p>
            将替换业务数据并撤销待发送邮件的审批。程序会先自动备份，合并保留现有禁止联系名单，暂停全部自动发送（包括开发信和订阅感谢信）。邮箱和模型登录保持不变。
            {state.settings.customerImportPath &&
              "名单同步也会暂停，可在工作区数据中手动恢复。"}
          </p>
          <div className="dialog-footer">
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => setPreview(undefined)}
            >
              取消
            </button>
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={() =>
                leaveWindowSafely(
                  () =>
                    void run({ type: "backup-restore", token: preview.token }),
                )
              }
            >
              {busy ? "正在恢复…" : "确认恢复"}
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
