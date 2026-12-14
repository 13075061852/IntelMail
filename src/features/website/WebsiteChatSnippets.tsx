import { Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

type Snippet = { id: string; text: string };
type Store = Record<string, Snippet[]>;
const storageKey = "intelmail.website-chat-snippets.v1";

function loadSnippets(): Store {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    if (!data || typeof data !== "object" || Array.isArray(data)) return {};
    return Object.fromEntries(
      Object.entries(data).filter(
        ([, items]) =>
          Array.isArray(items) &&
          items.every(
            (item) =>
              typeof item?.id === "string" && typeof item.text === "string",
          ),
      ),
    );
  } catch {
    return {};
  }
}

export function WebsiteChatSnippets({
  threadId,
  locale,
  onInsert,
}: {
  threadId: string;
  locale: string;
  onInsert: (text: string) => void;
}) {
  const [snippets, setSnippets] = useState(loadSnippets);
  const [mode, setMode] = useState<"notes" | "replies">();
  const [editing, setEditing] = useState<Snippet>();
  const key = mode === "notes" ? `note:${threadId}` : `reply:${locale}`;
  const rows = snippets[key] ?? [];

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(snippets));
    } catch {
      /* Workspace storage may be disabled. */
    }
  }, [snippets]);

  function toggle(next: "notes" | "replies") {
    setMode(mode === next ? undefined : next);
    setEditing(undefined);
  }

  function save() {
    if (!editing || !editing.text.trim()) return;
    const value = editing.text.trim();
    const updated = { id: editing.id, text: value };
    setSnippets((previous) => ({
      ...previous,
      [key]: rows.some((item) => item.id === updated.id)
        ? rows.map((item) => (item.id === updated.id ? updated : item))
        : [...rows, updated],
    }));
    setEditing(undefined);
  }

  return (
    <div className="website-chat-snippets">
      <div className="website-chat-snippet-actions">
        <button
          className="button"
          type="button"
          aria-expanded={mode === "notes"}
          onClick={() => toggle("notes")}
        >
          对话备注
        </button>
        <button
          className="button"
          type="button"
          aria-expanded={mode === "replies"}
          onClick={() => toggle("replies")}
        >
          快捷回复
        </button>
      </div>
      {mode && (
        <section
          className="website-chat-snippet-panel"
          aria-label={mode === "notes" ? "本机对话备注" : "本机快捷回复"}
        >
          <div className="website-admin-row">
            <small>保存在本机</small>
            <button
              className="button"
              type="button"
              onClick={() => setEditing({ id: crypto.randomUUID(), text: "" })}
            >
              <Plus size={13} />{" "}
              {mode === "notes" ? "添加备注" : "添加快捷回复"}
            </button>
          </div>
          {rows.map((item) => (
            <div className="website-chat-snippet-row" key={item.id}>
              {mode === "replies" ? (
                <button
                  className="text-button"
                  type="button"
                  title="填入回复框"
                  onClick={() => {
                    onInsert(item.text);
                    setMode(undefined);
                  }}
                >
                  {item.text}
                </button>
              ) : (
                <span>{item.text}</span>
              )}
              <button
                className="icon-button"
                type="button"
                aria-label="编辑"
                onClick={() => setEditing(item)}
              >
                <Pencil size={13} />
              </button>
              <button
                className="icon-button"
                type="button"
                aria-label="移除"
                onClick={() =>
                  setSnippets((previous) => ({
                    ...previous,
                    [key]: rows.filter((row) => row.id !== item.id),
                  }))
                }
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
          {editing && (
            <form
              className="website-admin-row"
              onSubmit={(event) => {
                event.preventDefault();
                save();
              }}
            >
              <input
                aria-label={mode === "notes" ? "备注内容" : "快捷回复内容"}
                maxLength={2000}
                value={editing.text}
                onChange={(event) =>
                  setEditing({ ...editing, text: event.target.value })
                }
              />
              <button className="button" disabled={!editing.text.trim()}>
                保存
              </button>
            </form>
          )}
        </section>
      )}
    </div>
  );
}
