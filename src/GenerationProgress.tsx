import { useEffect, useId, useRef, useState } from "react";
import { Check, Loader2, ChevronRight, X } from "lucide-react";
import { api } from "./bridge";
import { Dialog } from "./Dialog";
import {
  generationStageLabels,
  type GenerationProgress,
  type GenerationCustomerProgress,
} from "../shared/generation-progress";
import { displayError } from "../shared/error-text";
import "./generation-progress.css";

export function useGenerationProgress() {
  const [progress, setProgress] = useState<GenerationProgress>();
  useEffect(() => {
    let live = true;
    const update = (next: GenerationProgress) => {
      if (live)
        setProgress((previous) =>
          !previous || next.revision >= previous.revision ? next : previous,
        );
    };
    const off = api.onGenerationProgress(update);
    void api
      .getGenerationProgress()
      .then((p) => {
        if (p) update(p);
      })
      .catch(() => {});
    return () => {
      live = false;
      off();
    };
  }, []);
  return progress;
}
function elapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds >= 60
    ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
    : `${seconds} 秒`;
}
function context(task: GenerationCustomerProgress) {
  if (task.stage !== "drafting") return "";
  if (task.message.includes("未取得网页")) return "基于已有客户资料";
  const pages = task.message.match(/结合\s*(\d+)\s*个页面/);
  return pages ? `参考 ${pages[1]} 个已读页面` : "";
}
export function GenerationProgressPanel({
  progress,
  onLocate,
}: {
  progress: GenerationProgress;
  onLocate: (id: string) => boolean | void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [view, setView] = useState<"tasks" | "log">("tasks");
  const [details, setDetails] = useState(false);
  const [now, setNow] = useState(Date.now());
  const uid = useId();
  const logRef = useRef<HTMLOListElement>(null);
  const followLog = useRef(true);
  useEffect(() => {
    if (!progress.running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [progress.running]);
  useEffect(() => {
    if (followLog.current && logRef.current)
      logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [progress.revision, expanded, view]);
  if (dismissed) return null;
  const active = progress.active ?? [];
  const pending = progress.pending ?? [];
  const waiting =
    pending.length ||
    Math.max(0, progress.total - progress.processed - active.length);
  const clock = progress.running
    ? Math.max(now, progress.updatedAt)
    : progress.updatedAt;
  const failed = !progress.running && progress.stage === "failed";
  const taskRow = (task: GenerationCustomerProgress) => {
    const error = ["failed", "skipped"].includes(task.stage);
    return (
      <li
        key={task.customerId}
        className={`generation-task task-${task.stage}`}
      >
        <div className="generation-task-heading">
          <button
            type="button"
            className="generation-customer-link"
            title={task.customerName}
            onClick={() => {
              if (onLocate(task.customerId) !== false) setExpanded(false);
            }}
          >
            {task.customerName}
            <ChevronRight size={13} />
          </button>
          <span className="generation-task-time" title="本客户处理用时">
            {elapsed((task.endedAt ?? clock) - task.startedAt)}
          </span>
        </div>
        <div className="generation-task-status">
          <span className="generation-task-stage">
            {generationStageLabels[task.stage]}
          </span>
          {context(task) && <span>{context(task)}</span>}
        </div>
        {(details || error) && (
          <p className="generation-task-detail">{displayError(task.message)}</p>
        )}
      </li>
    );
  };
  return (
    <>
      <section
        className={`generation-progress ${failed ? "has-failure" : ""}`}
        aria-label="研究与写信进度"
      >
        <GenerationControls progress={progress} />
        <div className="generation-summary">
          {progress.running ? (
            <Loader2 size={17} className="spin" />
          ) : failed ? (
            <X size={17} />
          ) : (
            <Check size={17} />
          )}
          <div className="generation-progress-title">
            <strong>
              {progress.running
                ? "研究与写信进行中"
                : failed
                  ? "研究与写信未全部完成"
                  : "研究与写信已完成"}
            </strong>
            <span>
              已处理 {progress.processed} / {progress.total}
              {progress.failed > 0 && ` · 失败或跳过 ${progress.failed}`}
              {!progress.running && ` · 成功 ${progress.succeeded}`}
            </span>
          </div>
          <span className="generation-capacity">
            {progress.running
              ? `${active.length} 位正在处理${waiting ? ` · ${waiting} 位排队` : ""}`
              : waiting
                ? `${waiting} 位未处理`
                : ""}
          </span>
          <span className="generation-elapsed" title="本批任务用时">
            {elapsed(clock - progress.startedAt)}
          </span>
          <button
            type="button"
            className="text-button generation-open"
            aria-expanded={expanded}
            onClick={() => setExpanded(true)}
          >
            {progress.running ? "查看进度" : "查看结果"}
            <ChevronRight size={14} />
          </button>
          {!progress.running && (
            <button
              type="button"
              className="icon-button"
              aria-label="关闭生成进度"
              onClick={() => setDismissed(true)}
            >
              <X size={15} />
            </button>
          )}
        </div>
      </section>
      {expanded && (
        <Dialog
          title="研究与写信任务"
          className="generation-drawer"
          close={() => setExpanded(false)}
        >
          <div className="generation-drawer-summary">
            <div className="generation-completion">
              <strong>
                {progress.processed}
                <small> / {progress.total}</small>
              </strong>
              <span>已处理客户</span>
            </div>
            <div className="generation-queue-stats">
              <span>
                <b>{active.length}</b> 正在处理
              </span>
              <span>
                <b>{waiting}</b> {progress.running ? "等待处理" : "未处理"}
              </span>
              {progress.failed > 0 && (
                <span className="generation-failure-count">
                  <b>{progress.failed}</b> 失败或跳过
                </span>
              )}
            </div>
          </div>
          <div
            className="generation-panel-tabs"
            role="tablist"
            aria-label="任务面板视图"
            onKeyDown={(event) => {
              if (
                !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
              )
                return;
              event.preventDefault();
              const next =
                event.key === "Home"
                  ? "tasks"
                  : event.key === "End"
                    ? "log"
                    : view === "tasks"
                      ? "log"
                      : "tasks";
              setView(next);
              event.currentTarget
                .querySelector<HTMLButtonElement>(`[data-view="${next}"]`)
                ?.focus();
            }}
          >
            {(["tasks", "log"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                id={`${uid}-${tab}`}
                data-view={tab}
                aria-selected={view === tab}
                aria-controls={`${uid}-panel`}
                tabIndex={view === tab ? 0 : -1}
                onClick={() => setView(tab)}
              >
                {tab === "tasks"
                  ? "客户任务"
                  : `执行记录 · ${progress.events.length}`}
              </button>
            ))}
          </div>
          <div
            className={`generation-drawer-body ${view === "log" ? "log-view" : ""}`}
            id={`${uid}-panel`}
            role="tabpanel"
            aria-labelledby={`${uid}-${view}`}
          >
            {view === "tasks" ? (
              <>
                <div className="generation-task-tools">
                  <span>并发上限 {progress.concurrency} 位</span>
                  <button
                    type="button"
                    className="text-button"
                    aria-pressed={details}
                    onClick={() => setDetails(!details)}
                  >
                    {details ? "收起处理详情" : "显示处理详情"}
                  </button>
                </div>
                {!!active.length && (
                  <section className="generation-active-section">
                    <h3>正在处理</h3>
                    <ul className="generation-task-list">
                      {active.map(taskRow)}
                    </ul>
                  </section>
                )}
                {!!pending.length && progress.running && (
                  <section className="generation-pending-section">
                    <h3>等待处理 · {pending.length} 位</h3>
                    <ul className="generation-task-list">
                      {pending.map((task) => (
                        <li
                          key={task.customerId}
                          className="generation-task task-waiting"
                        >
                          <div className="generation-task-heading">
                            <button
                              type="button"
                              className="generation-customer-link"
                              title={task.customerName}
                              onClick={() => {
                                if (onLocate(task.customerId) !== false)
                                  setExpanded(false);
                              }}
                            >
                              {task.customerName}
                              <ChevronRight size={13} />
                            </button>
                            <span className="generation-task-time">
                              第 {task.index + 1} 位
                            </span>
                          </div>
                          <div className="generation-task-status">
                            <span className="generation-task-stage">
                              等待空闲并发
                            </span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {!active.length && (
                  <p className="generation-job-message" role="status">
                    {progress.message}
                  </p>
                )}
                {!!progress.recent?.length && (
                  <section className="generation-recent">
                    <h3>最近结果</h3>
                    <ul className="generation-task-list">
                      {progress.recent.map(taskRow)}
                    </ul>
                  </section>
                )}
              </>
            ) : (
              <div className="generation-event-log">
                <ol
                  ref={logRef}
                  onScroll={(e) => {
                    const el = e.currentTarget;
                    followLog.current =
                      el.scrollHeight - el.scrollTop - el.clientHeight < 24;
                  }}
                >
                  {progress.events.map((event, index) => (
                    <li key={`${event.at}-${index}`}>
                      <time>{new Date(event.at).toLocaleTimeString()}</time>
                      <div>
                        {event.customerName && (
                          <strong>{event.customerName}</strong>
                        )}
                        <p>{event.message}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}

function GenerationControls({ progress }: { progress: GenerationProgress }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function act(action: "stop-pending" | "cancel", customerId?: string) {
    setBusy(true);
    setError("");
    try {
      await api.workspace({ type: "generation-control", action, customerId });
    } catch (e) {
      setError(displayError(e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="generation-controls">
      <div className="action-row">
        {progress.running ? (
          <>
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => void act("stop-pending")}
            >
              停止后续任务
            </button>
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => void act("cancel")}
            >
              取消本批
            </button>
            {progress.active.map((task) => (
              <button
                type="button"
                className="text-button"
                disabled={busy}
                key={task.customerId}
                onClick={() => void act("cancel", task.customerId)}
              >
                取消 {task.customerName}
              </button>
            ))}
          </>
        ) : (
          !!progress.retryIds?.length && (
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  await api.generate(progress.retryIds!);
                } catch (e) {
                  setError(
                    displayError(e instanceof Error ? e.message : String(e)),
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              重试失败及未完成项（{progress.retryIds.length}）
            </button>
          )
        )}
      </div>
      {error && (
        <div role="alert" className="warning">
          {error}
        </div>
      )}
    </div>
  );
}
