import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { Loader2, Search } from "lucide-react";
import { websiteLanguageLabel } from "../../../shared/website/contact-source";
import {
  websiteVisitRanges,
  type WebsiteAnalytics,
  type WebsiteSubscriptions,
  type WebsiteVisitRange,
} from "../../../shared/website/inquiries";
import { Select } from "../../components/Select";
import type { SubscriptionThanksStatus } from "../../../shared/website/subscription-thanks";

const thanksLabel = {
  pending: "待发送",
  sent: "已发送",
  failed: "未发送",
  uncertain: "待核查",
};

const formatCount = (number: number) => number.toLocaleString("zh-CN");
const sources = new Map([
  ["home-subscribe-email", "首页订阅"],
  ["about-subscribe-email", "关于页订阅"],
  ["product-subscribe-email", "产品页订阅"],
  ["quality-subscribe-email", "OEM / ODM 页订阅"],
]);
const subscriptionSource = (source?: string | null) =>
  sources.get(source ?? "") ?? (source || "网站订阅");
const rangeOptions = websiteVisitRanges.map((days) => ({
  value: String(days),
  label: `最近 ${days} 天`,
}));

function LoadingData() {
  return (
    <p className="website-contact-loading" role="status">
      <Loader2 className="spin" size={16} /> 正在读取网站数据…
    </p>
  );
}

export function WebsiteSubscriptionsPanel({
  rows,
  busy,
  formatTime,
  outcomes,
}: {
  rows?: WebsiteSubscriptions;
  busy: boolean;
  formatTime: (value: string) => string;
  outcomes?: SubscriptionThanksStatus["outcomes"];
}) {
  const [search, setSearch] = useState("");
  if (!rows) return busy ? <LoadingData /> : null;
  const query = search.trim().toLowerCase();
  const filtered = rows.filter((row) =>
    [
      row.email,
      websiteLanguageLabel(row.locale),
      row.locale,
      subscriptionSource(row.source),
    ].some((value) => value.toLowerCase().includes(query)),
  );
  return (
    <>
      <div className="website-inquiries-toolbar">
        <label className="website-inquiries-search">
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            aria-label="搜索订阅邮箱、语言或来源"
            placeholder="搜索邮箱、语言或来源"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <span className="website-inquiries-count">
          已加载 {rows.length} 条{rows.length === 200 ? "（最近 200 条）" : ""}
        </span>
      </div>
      {filtered.length ? (
        <div className="website-contact-scroll">
          <table className="website-contact-table" aria-label="邮件订阅列表">
            <thead>
              <tr>
                <th>邮箱</th>
                <th>订阅时间</th>
                <th>来源</th>
                <th>页面语言</th>
                <th>状态</th>
                <th>感谢信</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((row) => {
                const status = row.status ?? "待处理";
                const outcome = outcomes?.[String(row.id)];
                return (
                  <tr key={row.id}>
                    <td>{row.email}</td>
                    <td>{formatTime(row.created_at)}</td>
                    <td>{subscriptionSource(row.source)}</td>
                    <td>{websiteLanguageLabel(row.locale)}</td>
                    <td>
                      <span
                        className="website-inquiry-status"
                        data-status={status}
                      >
                        {status}
                      </span>
                    </td>
                    <td>{outcome ? thanksLabel[outcome] : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="website-contact-loading">
          {rows.length ? "没有匹配的订阅邮箱" : "网站暂无邮件订阅"}
        </p>
      )}
    </>
  );
}

export function WebsiteAnalyticsControls({
  busy,
  days,
  changeRange,
}: {
  busy: boolean;
  days: WebsiteVisitRange;
  changeRange: (days: WebsiteVisitRange) => void;
}) {
  return (
    <div className="website-analytics-controls">
      <span>按北京时间统计</span>
      <Select
        ariaLabel="访问统计日期范围"
        value={String(days)}
        options={rangeOptions}
        disabled={busy}
        onChange={(value) => {
          const range = websiteVisitRanges.find(
            (item) => String(item) === value,
          );
          if (range !== undefined && range !== days) changeRange(range);
        }}
      />
    </div>
  );
}

export function WebsiteAnalyticsPanel({
  analytics,
  busy,
}: {
  analytics?: WebsiteAnalytics;
  busy: boolean;
}) {
  const periods = [
    ["week", "本周"],
    ["month", "本月"],
    ["year", "今年"],
    ["total", "累计"],
  ] as const;
  return analytics ? (
    <div className="website-contact-scroll website-contact-analytics">
      <div className="website-contact-metrics" aria-label="访问概览">
        {periods.map(([key, title]) => (
          <section className="website-contact-metric" key={key}>
            <h2>{title}</h2>
            <strong>{formatCount(analytics.summary[key].pageViews)}</strong>
            <span>
              次浏览 · {formatCount(analytics.summary[key].visitors)} 位访客
            </span>
          </section>
        ))}
      </div>
      {analytics.daily.length ? (
        <WebsiteVisitChart key={analytics.rangeDays} daily={analytics.daily} />
      ) : (
        <p className="website-contact-loading">所选日期范围暂无访问数据</p>
      )}
    </div>
  ) : busy ? (
    <LoadingData />
  ) : null;
}

function WebsiteVisitChart({ daily }: { daily: WebsiteAnalytics["daily"] }) {
  const [selectedDate, setSelectedDate] = useState<string>();
  const days = daily.toSorted((a, b) => a.date.localeCompare(b.date));
  const last = days.length - 1;
  const selectedIndex = days.findIndex((day) => day.date === selectedDate);
  const index = selectedIndex === -1 ? last : selectedIndex;
  const selected = days[index];
  const peak = days.reduce(
    (max, day) => Math.max(max, day.pageViews, day.visitors),
    0,
  );
  const roughStep = Math.max(1, peak / 4);
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const factor =
    [1, 2, 2.5, 5, 10].find((value) => value * magnitude >= roughStep) ?? 10;
  const step = Math.ceil(factor * magnitude);
  const ticks = [4, 3, 2, 1, 0].map((value) => value * step);
  const tickIntervals = Math.min(4, last);
  const dateTicks = Array.from({ length: tickIntervals + 1 }, (_, i) =>
    Math.round((i * last) / (tickIntervals || 1)),
  );
  const x = (i: number) => (last ? (100 * i) / last : 50);
  const y = (value: number) => 100 * (1 - value / (4 * step));
  const points = (key: "pageViews" | "visitors") =>
    days.map((day, i) => `${x(i)},${y(day[key])}`).join(" ");
  const pointIndexes = days.length <= 30 ? days.map((_, i) => i) : [index];

  function selectPointerDay(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const relativeX = (event.clientX - rect.left) / rect.width;
    const next = Math.max(0, Math.min(last, Math.round(relativeX * last)));
    setSelectedDate(days[next].date);
  }

  function selectKeyboardDay(event: KeyboardEvent<HTMLDivElement>) {
    let next: number;
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowDown":
        next = Math.max(0, index - 1);
        break;
      case "ArrowRight":
      case "ArrowUp":
        next = Math.min(last, index + 1);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = last;
        break;
      default:
        return;
    }
    event.preventDefault();
    setSelectedDate(days[next].date);
  }

  return (
    <section
      className="website-visit-chart"
      aria-labelledby="website-visit-chart-title"
    >
      <header className="website-visit-chart-header">
        <h2 id="website-visit-chart-title">每日访问趋势</h2>
        <div className="website-visit-chart-readout">
          <time dateTime={selected.date}>{selected.date}</time>
          <span className="website-visit-series is-views">
            浏览量 <strong>{formatCount(selected.pageViews)}</strong>
          </span>
          <span className="website-visit-series is-visitors">
            独立访客 <strong>{formatCount(selected.visitors)}</strong>
          </span>
        </div>
      </header>
      <div className="website-visit-chart-body">
        <div className="website-visit-y-axis" aria-hidden="true">
          {ticks.map((value) => (
            <span key={value}>{formatCount(value)}</span>
          ))}
        </div>
        <div
          className="website-visit-chart-plot"
          data-point-density={days.length <= 7 ? "low" : "medium"}
          tabIndex={0}
          role="slider"
          aria-label="查看每日访问数据"
          aria-valuemin={1}
          aria-valuemax={days.length}
          aria-valuenow={index + 1}
          aria-valuetext={`${selected.date}，浏览量 ${formatCount(selected.pageViews)}，独立访客 ${formatCount(selected.visitors)}`}
          onPointerMove={selectPointerDay}
          onPointerDown={selectPointerDay}
          onKeyDown={selectKeyboardDay}
        >
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {ticks.map((value) => (
              <line
                key={value}
                x1="0"
                x2="100"
                y1={y(value)}
                y2={y(value)}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            <line
              className="website-visit-guide"
              x1={x(index)}
              x2={x(index)}
              y1="0"
              y2="100"
              vectorEffect="non-scaling-stroke"
            />
            <polyline
              className="is-views"
              points={points("pageViews")}
              vectorEffect="non-scaling-stroke"
            />
            <polyline
              className="is-visitors"
              points={points("visitors")}
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {pointIndexes.map((i) =>
            (["pageViews", "visitors"] as const).map((metric) => (
              <span
                key={`${i}-${metric}`}
                aria-hidden="true"
                className={`website-visit-point ${metric === "pageViews" ? "is-views" : "is-visitors"}`}
                data-active={i === index}
                style={{ left: `${x(i)}%`, top: `${y(days[i][metric])}%` }}
              >
                <span>{formatCount(days[i][metric])}</span>
              </span>
            )),
          )}
        </div>
        <div className="website-visit-x-axis" aria-hidden="true">
          {dateTicks.map((i) => (
            <span key={i} style={{ left: `${x(i)}%` }}>
              {days[i].date.slice(5)}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}
