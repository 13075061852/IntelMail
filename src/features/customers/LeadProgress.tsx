import {
  Check,
  ChevronDown,
  CircleDashed,
  Loader2,
  Search,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { LeadJob, LeadSite } from "../../../shared/customers/lead-jobs";
import {
  leadStageLabels,
  leadSiteStatusLabels,
} from "../../../shared/customers/lead-jobs";
import "./lead-progress.css";

function seconds(ms: number) {
  const total = Math.max(0, Math.round(ms / 1000));
  return total >= 60
    ? `${Math.floor(total / 60)} 分 ${total % 60} 秒`
    : `${total} 秒`;
}

function siteIcon(site: LeadSite) {
  if (site.status === "reading")
    return <Loader2 size={13} className="spin" aria-hidden="true" />;
  if (site.status === "done")
    return <Check size={13} className="lead-site-done" aria-hidden="true" />;
  if (site.status === "skipped")
    return <X size={13} className="lead-site-skipped" aria-hidden="true" />;
  return (
    <CircleDashed size={13} className="lead-site-pending" aria-hidden="true" />
  );
}

function SiteRow({ site }: { site: LeadSite }) {
  const duration =
    site.startedAt && site.endedAt ? site.endedAt - site.startedAt : undefined;
  return (
    <li className={`lead-site lead-site-${site.status}`}>
      <span className="lead-site-icon">{siteIcon(site)}</span>
      <div className="lead-site-body">
        <div className="lead-site-heading">
          <span className="lead-site-host">{site.host}</span>
          {duration !== undefined && (
            <span className="lead-site-time">{seconds(duration)}</span>
          )}
        </div>
        <div className="lead-site-status">
          <span>{leadSiteStatusLabels[site.status]}</span>
          {site.note && <span className="lead-site-note">{site.note}</span>}
        </div>
      </div>
    </li>
  );
}

export function LeadProgressDetail({
  job,
  sitesOpen: initialOpen,
}: {
  job: LeadJob;
  sitesOpen?: boolean;
}) {
  const [now, setNow] = useState(Date.now());
  const [openLog, setOpenLog] = useState(false);
  const [sitesOpen, setSitesOpen] = useState(initialOpen ?? job.running);
  useEffect(() => {
    if (!job.running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [job.running]);
  const clock = job.running ? Math.max(now, job.updatedAt) : job.updatedAt;
  const elapsed = seconds(clock - new Date(job.startedAt).getTime());
  const done = job.sites.filter(
    (site) => site.status === "done" || site.status === "skipped",
  ).length;
  const percent = job.sites.length
    ? Math.round((done / job.sites.length) * 100)
    : 0;
  const steps = useMemo(() => {
    const order: (keyof typeof leadStageLabels)[] = [
      "search",
      "filter",
      "crawl",
      "finish",
    ];
    const current = order.indexOf(job.stage);
    return order.map((stage, index) => ({
      stage,
      state:
        index < current || (!job.running && job.phase === "done")
          ? "done"
          : index === current
            ? job.running
              ? "active"
              : job.phase === "error" || job.phase === "cancelled"
                ? "stopped"
                : "done"
            : "pending",
    }));
  }, [job.stage, job.running, job.phase]);

  return (
    <div className="lead-progress-detail">
      <ol className="lead-stages">
        {steps.map((step) => (
          <li key={step.stage} className={`lead-stage state-${step.state}`}>
            <span className="lead-stage-dot" aria-hidden="true">
              {step.state === "done" ? (
                <Check size={11} />
              ) : step.state === "active" ? (
                <Loader2 size={11} className="spin" />
              ) : step.state === "stopped" ? (
                <X size={11} />
              ) : null}
            </span>
            <span>{leadStageLabels[step.stage]}</span>
          </li>
        ))}
      </ol>

      <div className="lead-progress-meta">
        <span>
          {job.running ? (
            <Loader2 size={13} className="spin" aria-hidden="true" />
          ) : job.error ? (
            <X size={13} aria-hidden="true" />
          ) : (
            <Check size={13} aria-hidden="true" />
          )}
          {job.message}
        </span>
        <span className="lead-progress-elapsed">用时 {elapsed}</span>
      </div>

      {job.sites.length > 0 && (
        <>
          <div className="lead-progress-bar">
            <div className="lead-progress-track">
              <span style={{ width: `${percent}%` }} />
            </div>
            <span>
              {done} / {job.sites.length} 个网站
            </span>
          </div>
          <button
            type="button"
            className="lead-log-toggle lead-sites-toggle"
            aria-expanded={sitesOpen}
            onClick={() => setSitesOpen((value) => !value)}
          >
            {sitesOpen ? "收起网站明细" : "查看网站明细"}
            <ChevronDown
              size={13}
              className={sitesOpen ? "is-open" : ""}
              aria-hidden="true"
            />
          </button>
          {sitesOpen && (
            <ul className="lead-site-list">
              {job.sites.map((site) => (
                <SiteRow key={site.url} site={site} />
              ))}
            </ul>
          )}
        </>
      )}

      {job.running && job.stage === "search" && (
        <div className="lead-progress-hint">
          <Search size={13} aria-hidden="true" />
          正在等待搜索服务返回候选公司…
        </div>
      )}

      <button
        type="button"
        className="lead-log-toggle"
        aria-expanded={openLog}
        onClick={() => setOpenLog((value) => !value)}
      >
        过程日志（{job.log.length}）
        <ChevronDown
          size={13}
          className={openLog ? "is-open" : ""}
          aria-hidden="true"
        />
      </button>
      {openLog && (
        <ol className="lead-log">
          {job.log.map((entry, index) => (
            <li key={`${entry.at}-${index}`}>
              <time dateTime={new Date(entry.at).toISOString()}>
                {new Date(entry.at).toLocaleTimeString("zh-CN", {
                  hour12: false,
                })}
              </time>
              <span>{entry.text}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** Compact bar on the customer page; expands into the full breakdown. */
export function LeadProgressBar({
  job,
  onOpen,
  onStop,
  onDismiss,
}: {
  job: LeadJob;
  onOpen: () => void;
  onStop: () => void;
  onDismiss: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const done = job.sites.filter(
    (site) => site.status === "done" || site.status === "skipped",
  ).length;
  const percent = job.sites.length
    ? Math.round((done / job.sites.length) * 100)
    : 0;
  return (
    <section className="lead-progress-card" aria-label="客户开发进度">
      <div className="lead-progress-row">
        {job.running ? (
          <Loader2 size={16} className="spin" aria-hidden="true" />
        ) : job.error ? (
          <X size={16} aria-hidden="true" />
        ) : (
          <Check size={16} aria-hidden="true" />
        )}
        <div className="lead-progress-copy">
          <strong>
            客户开发 · {job.request.need.slice(0, 24)}
            {job.request.need.length > 24 ? "…" : ""}
          </strong>
          <span>{job.message}</span>
        </div>
        {job.sites.length > 0 && (
          <span className="lead-progress-count">
            {done} / {job.sites.length} 个网站
          </span>
        )}
        <button
          type="button"
          className="text-button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "收起" : "详情"}
        </button>
        {job.running ? (
          <button type="button" className="button" onClick={onStop}>
            停止
          </button>
        ) : null}
        <button type="button" className="button primary" onClick={onOpen}>
          {job.results.length ? `查看结果 ${job.results.length}` : "打开"}
        </button>
        {!job.running && (
          <button
            type="button"
            className="icon-button"
            aria-label="隐藏开发进度"
            onClick={onDismiss}
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      {job.sites.length > 0 && (
        <div className="lead-progress-line" aria-hidden="true">
          <span style={{ width: `${percent}%` }} />
        </div>
      )}
      {expanded && (
        <div className="lead-progress-body">
          <LeadProgressDetail job={job} />
        </div>
      )}
    </section>
  );
}
