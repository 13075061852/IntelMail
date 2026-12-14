import { useEffect, useMemo, useState } from "react";
import { Archive, ArchiveRestore, FileText } from "lucide-react";
import { draftStatus, type MailDraft } from "../../../shared/mail/outgoing";
import { displayError } from "../../../shared/error-text";
import { api } from "../../bridge";
import { Dialog } from "../../components/Dialog";
import "./mail-composer.css";
import "./draft-library.css";

type Folder = "active" | "history" | "archive";
const folders = ["active", "history", "archive"] as const;
const labels = { active: "未完成", history: "已发送", archive: "已归档" };
const pageSize = 40;

export function DraftLibrary({
  account,
  openDraft,
  close,
}: {
  account: string;
  openDraft: (draft: MailDraft) => void;
  close: () => void;
}) {
  const [rows, setRows] = useState<MailDraft[]>([]);
  const [folder, setFolder] = useState<Folder>("active");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState("");
  const [page, setPage] = useState(0);
  useEffect(() => {
    let sequence = 0;
    const reload = async () => {
      const id = ++sequence;
      try {
        const next = await api.getMailDrafts();
        if (id === sequence) {
          setRows(
            next.filter(
              (item) => item.account.toLowerCase() === account.toLowerCase(),
            ),
          );
          setError("");
        }
      } catch (e) {
        if (id === sequence)
          setError(displayError(e instanceof Error ? e.message : String(e)));
      } finally {
        if (id === sequence) setLoading(false);
      }
    };
    void reload();
    const unsubscribe = api.onChange(reload);
    return () => {
      sequence++;
      unsubscribe();
    };
  }, [account]);
  const grouped = useMemo(() => {
    const sections: Record<Folder, MailDraft[]> = {
      active: [],
      history: [],
      archive: [],
    };
    const term = query.trim().toLowerCase();
    for (const row of rows) {
      if (
        term &&
        ![row.subject, row.to].some((value) =>
          value.toLowerCase().includes(term),
        )
      )
        continue;
      sections[
        row.archivedAt
          ? "archive"
          : row.status === "sent"
            ? "history"
            : "active"
      ].push(row);
    }
    return sections;
  }, [rows, query]);
  const list = grouped[folder],
    pages = Math.ceil(list.length / pageSize),
    current = Math.max(0, Math.min(page, pages - 1));
  const archive = async (row: MailDraft) => {
    setError("");
    setWorking(row.id);
    try {
      const updated = await api.mailDraftAction({
        type: "archive",
        id: row.id,
        version: row.version,
        archive: !row.archivedAt,
      });
      setRows((rows) =>
        rows.map((d) =>
          d.id === updated.id && d.version === updated.version ? updated : d,
        ),
      );
    } catch (e) {
      setError(displayError(e instanceof Error ? e.message : String(e)));
    } finally {
      setWorking("");
    }
  };
  return (
    <Dialog title="草稿与发件记录" close={close} className="mail-drafts-dialog">
      <div className="draft-filters">
        <div className="action-row" aria-label="记录分类">
          {folders.map((key) => (
            <button
              type="button"
              key={key}
              className={folder === key ? "button primary" : "button"}
              aria-pressed={folder === key}
              onClick={() => {
                setFolder(key);
                setPage(0);
              }}
            >
              {labels[key]} {grouped[key].length}
            </button>
          ))}
        </div>
        <input
          type="search"
          placeholder="搜索收件人或主题"
          aria-label="搜索本机草稿"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(0);
          }}
        />
      </div>
      <div className="mail-drafts-content">
        <p className="mail-compose-note">
          {account} · 仅本机记录，归档不影响服务商邮箱。
        </p>
        {error && (
          <div role="alert" className="mail-compose-error">
            {error}
          </div>
        )}
        {list.length ? (
          list
            .slice(current * pageSize, (current + 1) * pageSize)
            .map((row) => {
              const label = row.archivedAt ? "取消归档" : "归档";
              return (
                <div key={row.id} className="draft-entry">
                  <button
                    type="button"
                    className="mail-draft-row"
                    disabled={!!row.archivedAt && row.status !== "sent"}
                    onClick={() => openDraft(row)}
                  >
                    <FileText size={16} />
                    <span>
                      <strong>{row.subject || "（无主题草稿）"}</strong>
                      <small>{row.to || "尚未填写收件人"}</small>
                    </span>
                    <em className={"mail-draft-status " + row.status}>
                      {draftStatus[row.status]}
                    </em>
                    <time>
                      {new Date(row.updatedAt).toLocaleDateString("zh-CN")}
                    </time>
                  </button>
                  {!["uncertain", "sending"].includes(row.status) && (
                    <button
                      className="icon-button"
                      type="button"
                      aria-label={
                        label + " " + (row.subject || row.to || "草稿")
                      }
                      title={label}
                      disabled={!!working}
                      onClick={() => void archive(row)}
                    >
                      {row.archivedAt ? (
                        <ArchiveRestore size={15} />
                      ) : (
                        <Archive size={15} />
                      )}
                    </button>
                  )}
                </div>
              );
            })
        ) : (
          <div className="empty">
            <FileText size={28} />
            <p>
              {loading
                ? "正在加载…"
                : query
                  ? "没有匹配的记录"
                  : "暂无" + labels[folder] + "记录"}
            </p>
          </div>
        )}
      </div>
      {pages > 1 && (
        <div className="dialog-footer">
          <button
            className="button"
            disabled={!current}
            onClick={() => setPage(current - 1)}
          >
            上一页
          </button>
          <span>
            {current + 1} / {pages}
          </span>
          <button
            className="button"
            disabled={current + 1 === pages}
            onClick={() => setPage(current + 1)}
          >
            下一页
          </button>
        </div>
      )}
    </Dialog>
  );
}
