import { RefreshCw, Search, Square } from "lucide-react";
import { useEffect, useState } from "react";
import type { CustomerInput } from "../shared/domain";
import type { LeadJob } from "../shared/lead-jobs";
import { api } from "./bridge";
import { displayError } from "../shared/error-text";
import { LeadProgressDetail } from "./LeadProgress";

type SearchStatus = Awaited<ReturnType<typeof api.leadSearchStatus>>;

export function useLeadJob() {
  const [job, setJob] = useState<LeadJob>();
  useEffect(() => {
    let live = true;
    const off = api.onLeadJob((next) => {
      if (live) setJob(next);
    });
    void api
      .getLeadJob()
      .then((value) => {
        if (live && value) setJob(value);
      })
      .catch(() => {});
    return () => {
      live = false;
      off();
    };
  }, []);
  return job;
}

function importPayload(job: LeadJob, indexes: number[]): CustomerInput[] {
  return indexes
    .map((index) => job.results[index])
    .filter(Boolean)
    .map((candidate) => ({
      name: candidate.name,
      email: candidate.email,
      website: candidate.website,
      country: candidate.country,
      contact: "",
      industry: candidate.industry,
    }));
}

export function LeadDiscovery({
  job,
  onImport,
  close,
}: {
  job?: LeadJob;
  onImport: (customers: CustomerInput[]) => Promise<void>;
  close: () => void;
}) {
  const [need, setNeed] = useState(job?.request.need ?? "");
  const [country, setCountry] = useState(job?.request.country ?? "");
  const [industry, setIndustry] = useState(job?.request.industry ?? "");
  const [selected, setSelected] = useState<number[]>([]);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const [config, setConfig] = useState<SearchStatus>();

  useEffect(() => {
    void api.leadSearchStatus().then(setConfig, () => {});
  }, []);

  const running = !!job?.running;
  const results = job?.results ?? [];
  const allSelected = results.length > 0 && selected.length === results.length;

  async function start() {
    if (!need.trim() || running) return;
    setStarting(true);
    setError("");
    setSelected([]);
    try {
      await api.startLeadDiscovery({ need, country, industry, limit: 10 });
    } catch (reason) {
      setError(
        displayError(reason instanceof Error ? reason.message : String(reason)),
      );
    } finally {
      setStarting(false);
    }
  }

  const toggle = (index: number) =>
    setSelected((value) =>
      value.includes(index)
        ? value.filter((item) => item !== index)
        : [...value, index],
    );

  return (
    <div className="lead-discovery">
      <div className="lead-discovery-body">
        <section className="lead-setup">
          <div className="lead-search-card">
            <div className="lead-search-row">
              <span
                className={`lead-search-dot${config ? " is-ready" : ""}`}
                aria-hidden="true"
              />
              <div>
                <strong>联网搜索</strong>
                <small>
                  {config
                    ? `pi-web-search · ${config.label}`
                    : "正在读取当前模型…"}
                </small>
              </div>
            </div>
          </div>
          <div className="lead-form-grid">
            <label className="lead-form-full">
              开发需求
              <textarea
                rows={3}
                value={need}
                onChange={(event) => setNeed(event.target.value)}
                placeholder="例如：美国户外用品零售商，销售帐篷与折叠家具"
                disabled={running}
              />
            </label>
            <label>
              目标国家
              <input
                value={country}
                onChange={(event) => setCountry(event.target.value)}
                placeholder="美国"
                disabled={running}
              />
            </label>
            <label>
              行业
              <input
                value={industry}
                onChange={(event) => setIndustry(event.target.value)}
                placeholder="户外产品"
                disabled={running}
              />
            </label>
          </div>
        </section>

        <section className="lead-run">
          {job && <LeadProgressDetail job={job} />}
          {error && (
            <p className="warning" role="alert">
              {error}
            </p>
          )}
          {job?.error && !error && (
            <p className="warning" role="alert">
              {job.error}
            </p>
          )}

          <div className="lead-results">
            <div className="lead-results-head">
              <div>
                <strong>候选客户 {results.length || ""}</strong>
                <small>
                  {results.length
                    ? "仅公开信息，导入前请核验"
                    : "完成后在这里挑选要导入的公司"}
                </small>
              </div>
              <div className="lead-results-actions">
                <button
                  type="button"
                  className="button"
                  disabled={!results.length}
                  onClick={() =>
                    setSelected(
                      allSelected ? [] : results.map((_, index) => index),
                    )
                  }
                >
                  {allSelected ? "取消全选" : "全选"}
                </button>
                <button
                  type="button"
                  className="button primary"
                  disabled={!selected.length}
                  onClick={() => void onImport(importPayload(job!, selected))}
                >
                  导入已选（{selected.length}）
                </button>
              </div>
            </div>
            {results.length > 0 ? (
              <ul className="lead-list">
                {results.map((result, index) => (
                  <li
                    key={result.website}
                    className={selected.includes(index) ? "is-selected" : ""}
                  >
                    <label className="lead-result">
                      <input
                        type="checkbox"
                        checked={selected.includes(index)}
                        onChange={() => toggle(index)}
                      />
                      <div className="lead-result-body">
                        <div className="lead-result-title">
                          <strong>{result.name}</strong>
                        </div>
                        <div className="lead-result-meta">
                          <span className="lead-result-host">
                            {result.website.replace(/^https?:\/\/(www\.)?/, "")}
                          </span>
                          {result.email ? (
                            <span className="lead-result-email">
                              {result.email}
                            </span>
                          ) : (
                            <span className="lead-result-no-email">
                              未找到公开邮箱
                            </span>
                          )}
                        </div>
                        <p className="lead-result-reason">{result.reason}</p>
                      </div>
                    </label>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="lead-results-empty">
                {running
                  ? "正在搜索，找到可读官网后会实时出现在这里。"
                  : "还没有候选客户。填好需求后点“开始开发”。"}
              </p>
            )}
          </div>
        </section>
      </div>

      <div className="dialog-footer lead-dialog-footer">
        {running ? (
          <>
            <button
              type="button"
              className="button"
              onClick={() => void api.cancelLeadDiscovery()}
            >
              <Square size={13} aria-hidden="true" />
              停止
            </button>
            <button type="button" className="button primary" onClick={close}>
              后台运行
            </button>
          </>
        ) : (
          <>
            <button type="button" className="button" onClick={close}>
              关闭
            </button>
            <button
              type="button"
              className="button primary"
              disabled={running || starting || !need.trim() || !config}
              onClick={() => void start()}
            >
              {starting ? (
                <RefreshCw size={14} className="spin" aria-hidden="true" />
              ) : (
                <Search size={14} aria-hidden="true" />
              )}
              {job?.finishedAt ? "重新开发" : "开始开发"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
