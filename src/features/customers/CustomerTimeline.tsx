import { useMemo, useState, type ReactNode } from "react";
import {
  ChevronDown,
  Clock3,
  FilePenLine,
  Inbox,
  Search,
  Send,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  latest,
  type Company,
  type Customer,
  type DraftOrigin,
} from "../../../shared/domain";
import { businessCardSource } from "../../../shared/mail/business-card";
import {
  personalCardDetails,
  personalCardImage,
  personalCardText,
} from "../../../shared/mail/personal-card";
import { mailTimestamp } from "../../../shared/mail/gmail";
import type { CustomerReply, SendRecord } from "../../../shared/workspace";
import type { MailDraft } from "../../../shared/mail/outgoing";
import { LinkifiedText } from "../../components/LinkifiedText";
import { api } from "../../bridge";
import { displayError } from "../../../shared/error-text";
import "./customer-timeline.css";

const kinds = { write: "写信", send: "发信", receive: "收信" } as const;
const icons = { write: FilePenLine, send: Send, receive: Inbox };
const sendStatus = {
  sending: "发送中",
  sent: "已发送",
  failed: "发送失败",
  uncertain: "待核查",
};
const pageSize = 30;
const localCardImage = /^data:image\/(?:png|jpeg|webp|gif);base64,/i;
const shortDate = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const fullDate = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "long",
  day: "numeric",
  weekday: "short",
});
type Entry = {
  id: string;
  kind: keyof typeof kinds;
  title: string;
  status?: string;
  at: string;
  subject?: string;
  meta?: string;
  account?: string;
  searchTerms?: string;
  render: (jump: (id: string) => void) => ReactNode;
};

function TemplateContext({ origin }: { origin?: DraftOrigin }) {
  return (
    <>
      {origin?.revisionFeedback && <p>重写意见：{origin.revisionFeedback}</p>}
      {origin?.templates?.map((template, index) => (
        <details className="timeline-template" key={index}>
          <summary>
            <FilePenLine size={14} aria-hidden="true" />
            <span>
              {index === 0 ? "主模板" : "参考模板"} · {template.name}
            </span>
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          {template.subject && <p>{template.subject}</p>}
          <div className="timeline-text">{template.body}</div>
        </details>
      ))}
    </>
  );
}

function DraftText({
  body,
  translation,
  company,
}: {
  body: string;
  translation?: { subject: string; body: string };
  company?: Company;
}) {
  const [translated, setTranslated] = useState(false);
  const businessCard = company && businessCardSource(company);
  const businessImage =
    businessCard && localCardImage.test(businessCard)
      ? businessCard
      : undefined;
  const personal = company?.attachPersonalCard
    ? personalCardDetails(company)
    : undefined;
  const personalImage =
    personal && company ? personalCardImage(company) : undefined;
  return (
    <section className="timeline-reading" aria-label="邮件正文">
      {translation && (
        <div className="timeline-language" role="group" aria-label="正文语言">
          <button
            type="button"
            aria-pressed={!translated}
            onClick={() => setTranslated(false)}
          >
            原文
          </button>
          <button
            type="button"
            aria-pressed={translated}
            onClick={() => setTranslated(true)}
          >
            中文译文
          </button>
        </div>
      )}
      {translated && translation?.subject && <h4>{translation.subject}</h4>}
      <div className="timeline-message" lang={translated ? "zh-CN" : undefined}>
        <LinkifiedText
          text={translated && translation ? translation.body : body}
        />
      </div>
      {(businessImage || personal) && (
        <div className="timeline-cards" aria-label="随邮件附带的名片">
          {businessImage && (
            <figure className="timeline-card">
              <figcaption>公司名片</figcaption>
              <img
                src={businessImage}
                alt={company?.name ? `${company.name} 公司名片` : "公司名片"}
              />
            </figure>
          )}
          {personal && (
            <figure className="timeline-card timeline-personal-card">
              <figcaption>个人名片</figcaption>
              {personalImage && localCardImage.test(personalImage) && (
                <img src={personalImage} alt={`${personal.name} 个人名片`} />
              )}
              <div className="timeline-card-details">
                <strong>{personal.name}</strong>
                <span>{personal.title}</span>
                <span>{personal.email}</span>
                <span>{personal.website}</span>
              </div>
            </figure>
          )}
        </div>
      )}
    </section>
  );
}

function SentBody({ record }: { record: SendRecord }) {
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  if (record.body || body) {
    const company =
      !record.legacy && !record.mailboxSynced ? record.company : undefined;
    const text = record.body || body;
    const personalSuffix = company?.attachPersonalCard
      ? `\n\n${personalCardText(company)}`
      : undefined;
    return (
      <DraftText
        body={
          personalSuffix && text.endsWith(personalSuffix)
            ? text.slice(0, -personalSuffix.length)
            : text
        }
        company={company}
      />
    );
  }
  if (!record.mailboxSynced) return <p>正文未记录</p>;
  return (
    <>
      <button
        type="button"
        className="text-button"
        disabled={loading}
        onClick={async () => {
          setLoading(true);
          setError("");
          try {
            const text = await api.readTimelineSent({
              customerId: record.customerId,
              sendRecordId: record.id,
            });
            if (text) setBody(text);
            else setError("这封邮件没有可显示的正文");
          } catch (failure) {
            setError(
              displayError(
                failure instanceof Error ? failure.message : String(failure),
              ) ?? "读取失败",
            );
          } finally {
            setLoading(false);
          }
        }}
      >
        {loading ? "正在读取…" : "读取已发送邮件正文"}
      </button>
      {error && <p role="status">{error}</p>}
    </>
  );
}

export function CustomerTimeline({
  customer,
  company,
  sends,
  replies,
  manualDrafts,
  renderReply,
  onFollowUp,
}: {
  customer: Customer;
  company: Company;
  sends: SendRecord[];
  replies: CustomerReply[];
  manualDrafts: MailDraft[];
  renderReply: (reply: CustomerReply) => ReactNode;
  onFollowUp: (record: SendRecord) => void;
}) {
  const [kind, setKind] = useState<"all" | Entry["kind"]>("all");
  const [query, setQuery] = useState("");
  const [account, setAccount] = useState("");
  const [after, setAfter] = useState("");
  const [before, setBefore] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [open, setOpen] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const entries = useMemo(() => {
    const rows: Entry[] = [];
    const drafts = [...(customer.archivedDrafts ?? []), ...customer.drafts];
    const stored = new Map(drafts.map((draft) => [draft.version, draft]));
    for (const draft of drafts) {
      const origin = draft.origin;
      let ancestor = origin;
      let previous = origin?.previousVersion;
      while (
        !ancestor?.templates?.length &&
        previous !== undefined &&
        previous < draft.version
      ) {
        const parent = stored.get(previous)?.origin;
        if (!parent) break;
        ancestor = parent;
        previous =
          parent.previousVersion !== undefined &&
          parent.previousVersion < previous
            ? parent.previousVersion
            : undefined;
      }
      const template = ancestor?.templates?.[0]?.name;
      const id = `draft:${draft.version}`;
      const draftCompany =
        (draft.approvedVersion === draft.version
          ? draft.approvedCompany
          : undefined) ??
        draft.company ??
        company;
      rows.push({
        id,
        kind: "write",
        at: draft.createdAt,
        subject: draft.subject,
        title:
          origin?.kind === "manual"
            ? origin.previousVersion
              ? "手动编辑"
              : "手动撰写"
            : origin?.kind === "ai"
              ? origin.previousVersion
                ? "AI 重写"
                : "AI 写信"
              : "草稿版本",
        status: `v${draft.version}`,
        searchTerms: ancestor?.templates?.map((item) => item.name).join(" "),
        meta: [
          template
            ? `主模板 · ${template}`
            : origin?.kind === "manual"
              ? "手动撰写"
              : "模板未记录",
          origin?.previousVersion && `源自 v${origin.previousVersion}`,
        ]
          .filter(Boolean)
          .join(" · "),
        render: (jump) => (
          <>
            {origin?.previousVersion && stored.has(origin.previousVersion) && (
              <button
                className="text-button"
                onClick={() => jump(`draft:${origin.previousVersion}`)}
              >
                查看原草稿 v{origin.previousVersion}
              </button>
            )}
            <DraftText
              key={draft.version}
              body={draft.body}
              translation={draft.translation}
              company={draftCompany}
            />
            <TemplateContext
              origin={origin?.templates?.length ? origin : ancestor}
            />
          </>
        ),
      });
      for (const [index, review] of (draft.reviewHistory ?? []).entries()) {
        rows.push({
          id: `${id}:review:${index}`,
          kind: "write",
          title: review.action === "approved" ? "已批准" : "已驳回",
          at: review.at,
          subject: draft.subject,
          meta: `草稿 v${draft.version}`,
          render: (jump) => (
            <>
              {review.feedback && <p>{review.feedback}</p>}
              <button className="text-button" onClick={() => jump(id)}>
                查看草稿 v{draft.version}
              </button>
            </>
          ),
        });
      }
    }
    for (const [index, item] of (customer.generationFailures ?? []).entries())
      rows.push({
        id: `failure:${index}`,
        kind: "write",
        title: "写信失败",
        at: item.at,
        meta: item.origin?.templates?.[0]?.name,
        subject: item.reason,
        render: () => <TemplateContext origin={item.origin} />,
      });
    for (const draft of manualDrafts) {
      const revisions = [
        ...(draft.priorVersions ?? []).filter(
          (v) => (v.customerId ?? draft.customerId) === customer.id,
        ),
        ...(draft.customerId === customer.id
          ? [{ ...draft, savedAt: draft.savedAt ?? draft.createdAt }]
          : []),
      ];
      for (const revision of revisions)
        rows.push({
          id: `manual:${draft.id}:${revision.version}`,
          kind: "write",
          title:
            revision.version > 1
              ? "手动编辑"
              : draft.replyMessageId
                ? "起草回复"
                : draft.followUpSendId
                  ? "起草跟进"
                  : "手动撰写",
          at: revision.savedAt,
          subject: revision.subject,
          status: `v${revision.version}`,
          account: draft.account,
          meta: `${draft.account} → ${revision.to ?? draft.to}`,
          render: (jump) => (
            <>
              <DraftText body={revision.body || "暂无正文"} />
              {draft.followUpSendId && (
                <button
                  className="text-button"
                  onClick={() => jump(`send:${draft.followUpSendId}`)}
                >
                  查看关联发信
                </button>
              )}
            </>
          ),
        });
    }
    for (const record of sends)
      rows.push({
        id: `send:${record.id}`,
        kind: "send",
        at: record.sentAt || record.submittedAt,
        title: "发信",
        status: sendStatus[record.status],
        subject: record.subject,
        account: record.from,
        meta: `${record.from || "未知账号"} → ${record.to}${record.version > 0 ? ` · 草稿 v${record.version}` : ""}${record.mailboxSynced ? " · 邮箱同步" : ""}`,
        render: (jump) => (
          <>
            <SentBody record={record} />
            {!!record.attachmentNames?.length && (
              <p>附件：{record.attachmentNames.join("、")}</p>
            )}
            {record.failureReason && <p>{record.failureReason}</p>}
            {record.resolution && (
              <p>
                核查结果：
                {record.resolution.outcome === "sent"
                  ? "已发送"
                  : "未发送"} · {record.resolution.note}
              </p>
            )}
            {record.mailDraftId &&
            manualDrafts.some((draft) => draft.id === record.mailDraftId) ? (
              <button
                className="text-button"
                onClick={() =>
                  jump(`manual:${record.mailDraftId}:${record.version}`)
                }
              >
                查看手动草稿
              </button>
            ) : (
              !record.mailDraftId &&
              stored.has(record.version) && (
                <button
                  className="text-button"
                  onClick={() => jump(`draft:${record.version}`)}
                >
                  查看写信版本 v{record.version}
                </button>
              )
            )}
            {record.status === "sent" &&
              record.from &&
              !record.legacy &&
              !customer.blocked && (
                <button
                  className="text-button"
                  onClick={() => onFollowUp(record)}
                >
                  起草跟进
                </button>
              )}
          </>
        ),
      });
    if (customer.sentAt && !sends.some((record) => record.status === "sent"))
      rows.push({
        id: "legacy-sent",
        kind: "send",
        title: "历史发信",
        status: "已发送",
        at: customer.sentAt,
        meta: customer.senderAccount,
        account: customer.senderAccount,
        render: () => <p>此历史记录只保留了发送时间和已有的账号信息。</p>,
      });
    if (customer.status === "queued") {
      const draft = latest(customer);
      if (draft)
        rows.push({
          id: `queue:${draft.version}`,
          kind: "send",
          title: "发信",
          status: "排队",
          at: draft.approvedAt ?? draft.createdAt,
          subject: draft.subject,
          account: customer.senderAccount,
          meta: customer.senderAccount,
          render: (jump) => (
            <button
              className="text-button"
              onClick={() => jump(`draft:${draft.version}`)}
            >
              查看排队草稿 v{draft.version}
            </button>
          ),
        });
    }
    for (const reply of replies) {
      const { message } = reply;
      const related =
        reply.sendRecordId ??
        sends.find(
          (record) =>
            record.threadId &&
            record.threadId === message.threadId &&
            record.from.toLowerCase() === reply.account.toLowerCase(),
        )?.id;
      rows.push({
        id: `receive:${reply.account}:${message.id}`,
        kind: "receive",
        at: message.date,
        title: related ? "收到客户回复" : "收到来信",
        subject: message.subject,
        status: message.unread ? "未读" : "已读",
        account: reply.account,
        meta: `${message.from} → ${reply.account}`,
        render: (jump) => (
          <>
            {renderReply(reply)}
            {related && sends.some((record) => record.id === related) && (
              <button
                className="text-button"
                onClick={() => jump(`send:${related}`)}
              >
                查看关联发信
              </button>
            )}
          </>
        ),
      });
    }
    return rows.sort((a, b) => mailTimestamp(b.at) - mailTimestamp(a.at));
  }, [
    customer,
    company,
    sends,
    replies,
    manualDrafts,
    renderReply,
    onFollowUp,
  ]);

  const dateKey = (at: string) => {
    const time = mailTimestamp(at);
    if (!time) return "";
    const date = new Date(time);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  };
  const filters = ["all", "write", "send", "receive"] as const;
  const accounts = [
    ...new Set(entries.flatMap((entry) => entry.account || [])),
  ];
  const needle = query.trim().toLowerCase();
  const filtered = entries.filter((entry) => {
    const date = dateKey(entry.at);
    return (
      (kind === "all" || entry.kind === kind) &&
      (!account || entry.account === account) &&
      (!needle ||
        [
          entry.title,
          entry.subject,
          entry.meta,
          entry.status,
          entry.searchTerms,
        ]
          .join(" ")
          .toLowerCase()
          .includes(needle)) &&
      (!after || date >= after) &&
      (!before || Boolean(date && date <= before))
    );
  });
  const groups = new Map<string, Entry[]>();
  for (const entry of filtered.slice(0, limit)) {
    const key = dateKey(entry.at) || "日期未记录";
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }
  const jump = (id: string) => {
    const index = entries.findIndex((entry) => entry.id === id);
    if (index < 0) return;
    setKind("all");
    setQuery("");
    setAccount("");
    setAfter("");
    setBefore("");
    setLimit(Math.max(pageSize, index + 1));
    setOpen(id);
    requestAnimationFrame(() =>
      document.getElementById(`timeline-${id}`)?.focus(),
    );
  };
  const recentSend = sends
    .filter((record) => record.status === "sent")
    .reduce(
      (last, record) =>
        Math.max(last, mailTimestamp(record.sentAt || record.submittedAt)),
      mailTimestamp(customer.sentAt ?? ""),
    );
  const recentReceive = replies.reduce(
    (last, reply) => Math.max(last, mailTimestamp(reply.message.date)),
    0,
  );
  const unread = replies.filter((reply) => reply.message.unread).length;
  const nextFollowUp = customer.workflow?.nextFollowUp;
  const hasDetails = Boolean(account || after || before);
  const clearDetails = () => {
    setAccount("");
    setAfter("");
    setBefore("");
    setLimit(pageSize);
  };
  return (
    <section className="customer-timeline" aria-label="往来时间线">
      {(recentSend > 0 || recentReceive > 0 || unread > 0 || nextFollowUp) && (
        <div className="timeline-overview">
          {recentSend > 0 && (
            <span>
              最近发信 <time>{shortDate.format(recentSend)}</time>
            </span>
          )}
          {recentReceive > 0 && (
            <span>
              最近收信 <time>{shortDate.format(recentReceive)}</time>
            </span>
          )}
          {unread > 0 && (
            <span className="timeline-unread">{unread} 封未读</span>
          )}
          {nextFollowUp && (
            <span>
              下次跟进 <time>{nextFollowUp}</time>
            </span>
          )}
        </div>
      )}
      {entries.length > 0 && (
        <div className="timeline-toolbar">
          <div className="timeline-kind" role="group" aria-label="记录类型">
            {filters.map((filter) => (
              <button
                type="button"
                key={filter}
                aria-pressed={filter === kind}
                onClick={() => {
                  setKind(filter);
                  setLimit(pageSize);
                }}
              >
                {filter === "all" ? "全部" : kinds[filter]}{" "}
                <span>
                  {filter === "all"
                    ? entries.length
                    : entries.filter((entry) => entry.kind === filter).length}
                </span>
              </button>
            ))}
          </div>
          <div className="timeline-search-row">
            <div className="timeline-search">
              <Search size={15} aria-hidden="true" />
              <input
                aria-label="搜索往来记录"
                placeholder="搜索主题、模板、邮箱"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setLimit(pageSize);
                }}
              />
              {query && (
                <button
                  type="button"
                  aria-label="清除搜索"
                  onClick={() => {
                    setQuery("");
                    setLimit(pageSize);
                  }}
                >
                  <X size={14} />
                </button>
              )}
            </div>
            <button
              type="button"
              className="timeline-filter-toggle"
              aria-expanded={showFilters}
              aria-controls="customer-timeline-filters"
              data-applied={hasDetails}
              onClick={() => setShowFilters(!showFilters)}
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
              筛选{hasDetails && <span className="timeline-filter-dot" />}
            </button>
          </div>
          {showFilters && (
            <div
              className="timeline-filter-panel"
              id="customer-timeline-filters"
            >
              <div className="timeline-filter-fields">
                <label>
                  开始日期
                  <input
                    type="date"
                    value={after}
                    max={before || undefined}
                    onChange={(event) => {
                      setAfter(event.target.value);
                      setLimit(pageSize);
                    }}
                  />
                </label>
                <label>
                  结束日期
                  <input
                    type="date"
                    value={before}
                    min={after || undefined}
                    onChange={(event) => {
                      setBefore(event.target.value);
                      setLimit(pageSize);
                    }}
                  />
                </label>
                {accounts.length > 1 && (
                  <label className="timeline-account-filter">
                    邮箱账号
                    <select
                      value={account}
                      onChange={(event) => {
                        setAccount(event.target.value);
                        setLimit(pageSize);
                      }}
                    >
                      <option value="">全部账号</option>
                      {accounts.map((value) => (
                        <option key={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              {hasDetails && (
                <button
                  type="button"
                  className="text-button"
                  onClick={clearDetails}
                >
                  清除筛选条件
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {!filtered.length && (
        <div className="detail-empty-state">
          <Clock3 size={24} />
          <h3>{entries.length ? "没有符合筛选条件的记录" : "暂无往来记录"}</h3>
          {entries.length > 0 && (
            <button
              type="button"
              className="text-button"
              onClick={() => {
                clearDetails();
                setKind("all");
                setQuery("");
              }}
            >
              查看全部记录
            </button>
          )}
        </div>
      )}
      {[...groups].map(([date, group]) => (
        <section key={date} className="timeline-day">
          <h3>
            {date === "日期未记录"
              ? date
              : fullDate.format(mailTimestamp(group[0].at))}
          </h3>
          <ol>
            {group.map((entry) => {
              const Icon = icons[entry.kind];
              const selected = entry.id === open;
              const timestamp = mailTimestamp(entry.at);
              return (
                <li key={entry.id} data-kind={entry.kind}>
                  <span className="timeline-icon" aria-hidden="true">
                    <Icon size={15} />
                  </span>
                  <button
                    type="button"
                    id={`timeline-${entry.id}`}
                    className="timeline-entry"
                    aria-expanded={selected}
                    onClick={() => setOpen(selected ? "" : entry.id)}
                  >
                    <span className="timeline-meta">
                      <b>{entry.title}</b>
                      {entry.status && (
                        <span
                          className="timeline-status"
                          data-status={entry.status}
                        >
                          {entry.status}
                        </span>
                      )}
                      <time
                        dateTime={
                          timestamp
                            ? new Date(timestamp).toISOString()
                            : undefined
                        }
                      >
                        {timestamp
                          ? new Date(timestamp).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            })
                          : ""}
                      </time>
                      <ChevronDown
                        className="timeline-chevron"
                        size={15}
                        aria-hidden="true"
                      />
                    </span>
                    {entry.subject && <strong>{entry.subject}</strong>}
                    {entry.meta && (
                      <small
                        className={
                          entry.meta === "模板未记录"
                            ? "timeline-missing"
                            : undefined
                        }
                      >
                        {entry.meta}
                      </small>
                    )}
                  </button>
                  {selected && (
                    <div className="timeline-content">{entry.render(jump)}</div>
                  )}
                </li>
              );
            })}
          </ol>
        </section>
      ))}
      {filtered.length > limit && (
        <button
          type="button"
          className="button"
          onClick={() => setLimit(limit + pageSize)}
        >
          加载更早记录
        </button>
      )}
    </section>
  );
}
