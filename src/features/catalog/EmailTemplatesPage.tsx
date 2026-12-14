import { useCallback, useEffect, useRef, useState } from "react";
import { ClipboardPaste, FileText, Plus, Search, Upload } from "lucide-react";
import type { Command } from "../../../shared/domain";
import {
  emailTemplateSchema,
  type EmailTemplate,
} from "../../../shared/composer/email-templates";
import { api } from "../../bridge";
import { Dialog } from "../../components/Dialog";
import { navigateSafely, useUnsaved } from "../../app/UnsavedChanges";
import "./email-templates.css";

const filters = [
  { value: "all", label: "全部" },
  { value: "enabled", label: "已启用" },
  { value: "disabled", label: "已停用" },
] as const;
type Filter = (typeof filters)[number]["value"];
type Operation = "importing" | "recognizing" | "saving" | "deleting";
type Editor = { draft: EmailTemplate; original?: EmailTemplate };

const blank = (): EmailTemplate => ({
  id: crypto.randomUUID(),
  name: "",
  subject: "",
  body: "",
  enabled: true,
  updatedAt: new Date().toISOString(),
});

function matchesTemplate(
  template: EmailTemplate,
  filter: Filter,
  query: string,
) {
  return (
    (filter === "all" || template.enabled === (filter === "enabled")) &&
    [template.name, template.subject, template.body].some((value) =>
      value.toLowerCase().includes(query),
    )
  );
}

function imageType(file: File) {
  if (/^image\/(png|jpeg|webp)$/.test(file.type)) return file.type;
  const ext = file.name.match(/\.(png|jpe?g|webp)$/i)?.[1].toLowerCase();
  return ext ? `image/${ext === "jpg" ? "jpeg" : ext}` : undefined;
}

async function readTemplate(file: File, onRecognition: () => void) {
  const mime = imageType(file);
  if (mime) {
    if (file.size > 10 * 1024 * 1024) throw new Error("截图不能超过 10 MB");
    onRecognition();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error("无法读取图片"));
      reader.readAsDataURL(file.slice(0, file.size, mime));
    });
    return { ...blank(), ...(await api.recognizeTemplateImage({ dataUrl })) };
  }
  if (!/\.(txt|md|html?)$/i.test(file.name))
    throw new Error("支持 PNG、JPG、WebP、TXT、Markdown 和 HTML 文件");
  if (file.size > 1024 * 1024) throw new Error("文件不能超过 1 MB");
  let body = await file.text();
  let subject = "";
  if (/\.html?$/i.test(file.name)) {
    const fragment = document.createElement("template");
    fragment.innerHTML = body;
    const content = fragment.content;
    subject = content.querySelector("title")?.textContent?.trim() ?? "";
    content
      .querySelectorAll(
        "script,style,iframe,object,noscript,head,title,template",
      )
      .forEach((node) => node.remove());
    content.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
    content
      .querySelectorAll("p,div,tr,li,h1,h2,h3")
      .forEach((node) => node.append("\n"));
    body = content.textContent ?? "";
  }
  body = body.trim();
  if (!body || body.length > 20000)
    throw new Error("模板正文不能为空，且不能超过 20,000 字");
  return {
    ...blank(),
    name: file.name.replace(/\.[^.]+$/, "").slice(0, 200),
    subject: subject.slice(0, 300),
    body,
  };
}

function TemplateStatus({ enabled }: { enabled: boolean }) {
  return (
    <span className={`template-status${enabled ? " enabled" : ""}`}>
      {enabled ? "已启用" : "已停用"}
    </span>
  );
}

export function EmailTemplatesPage({
  templates,
  command,
}: {
  templates: EmailTemplate[];
  command: (command: Command) => Promise<boolean>;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const [editor, setEditor] = useState<Editor>();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [operation, setOperation] = useState<Operation>();
  const [deleting, setDeleting] = useState<EmailTemplate>();
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const mounted = useRef(false);
  const operationLock = useRef(false);
  const dragDepth = useRef(0);
  const upload = useRef<HTMLInputElement>(null);

  const normalizedQuery = query.trim().toLowerCase();
  const visible = templates.filter((template) =>
    matchesTemplate(template, filter, normalizedQuery),
  );
  const selected =
    templates.find((template) => template.id === selectedId) ??
    visible[0] ??
    templates[0];
  const draft = editor?.draft;
  const existing =
    !!draft && templates.some((template) => template.id === draft.id);
  const busy = !!operation;
  const dirty =
    !!editor &&
    JSON.stringify(editor.draft) !== JSON.stringify(editor.original);

  const selectTemplate = (id: string) => {
    navigateSafely(() => {
      setSelectedId(id);
      setEditor(undefined);
      setError("");
    });
  };
  const startEditor = (value: EmailTemplate, original?: EmailTemplate) => {
    setEditor({ draft: value, original });
    setError("");
  };
  const updateDraft = (fields: Partial<EmailTemplate>) => {
    setEditor((current) =>
      current
        ? { ...current, draft: { ...current.draft, ...fields } }
        : current,
    );
  };
  const save = async () => {
    if (!draft || operationLock.current || !dirty) return false;
    const parsed = emailTemplateSchema.safeParse(draft);
    if (!parsed.success) {
      setError("请填写模板名称和正文，正文最多 20,000 字。");
      return false;
    }
    operationLock.current = true;
    setOperation("saving");
    setError("");
    try {
      if (!(await command({ type: "template-save", template: parsed.data })))
        return false;
      setSelectedId(parsed.data.id);
      setEditor(undefined);
      if (!matchesTemplate(parsed.data, filter, normalizedQuery)) {
        setFilter("all");
        setQuery("");
      }
      return true;
    } finally {
      operationLock.current = false;
      setOperation(undefined);
    }
  };
  useUnsaved(dirty, save);

  const remove = async () => {
    if (!deleting || operationLock.current) return;
    operationLock.current = true;
    setOperation("deleting");
    try {
      if (await command({ type: "template-delete", id: deleting.id })) {
        setSelectedId(
          visible.find((template) => template.id !== deleting.id)?.id,
        );
        setDeleting(undefined);
        setError("");
      }
    } finally {
      operationLock.current = false;
      setOperation(undefined);
    }
  };

  const receiveFiles = useCallback(async (files: File[]) => {
    if (operationLock.current) return;
    if (files.length !== 1) {
      setError("每次请上传一张截图或一个模板文件");
      return;
    }
    operationLock.current = true;
    setOperation("importing");
    setError("");
    let result: EmailTemplate;
    try {
      result = await readTemplate(files[0], () => setOperation("recognizing"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "上传失败");
      return;
    } finally {
      operationLock.current = false;
      setOperation(undefined);
    }
    if (!mounted.current) return;
    navigateSafely(() => {
      setEditor({ draft: result });
      setError("");
    });
  }, []);

  const pasteImage = async () => {
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((candidate) =>
          /^image\/(png|jpeg|webp)$/.test(candidate),
        );
        if (type) {
          const blob = await item.getType(type);
          void receiveFiles([new File([blob], "clipboard", { type })]);
          return;
        }
      }
      setError("剪贴板中没有图片，请先复制截图");
    } catch {
      setError("无法读取剪贴板，请在当前页面按 Ctrl+V 粘贴截图");
    }
  };

  useEffect(() => {
    mounted.current = true;
    const hasFiles = (event: DragEvent) =>
      event.dataTransfer?.types.includes("Files");
    const enter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth.current++;
      if (!operationLock.current) setDragging(true);
    };
    const over = (event: DragEvent) => {
      if (!event.dataTransfer || !hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = operationLock.current ? "none" : "copy";
    };
    const leave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDragging(false);
    };
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      void receiveFiles(Array.from(event.dataTransfer?.files ?? []));
    };
    const paste = (event: ClipboardEvent) => {
      const images = Array.from(event.clipboardData?.files ?? []).filter(
        (file) => file.type.startsWith("image/"),
      );
      if (!images.length) return;
      event.preventDefault();
      void receiveFiles(images);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    window.addEventListener("paste", paste);
    return () => {
      mounted.current = false;
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
      window.removeEventListener("paste", paste);
    };
  }, [receiveFiles]);

  return (
    <div className="templates-page">
      <header className="page-heading template-page-heading">
        <h1>邮件模板</h1>
        <div className="template-actions">
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => upload.current?.click()}
          >
            <Upload size={15} />
            上传模板
          </button>
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => void pasteImage()}
          >
            <ClipboardPaste size={15} />
            粘贴截图
          </button>
          <button
            type="button"
            className="button primary"
            disabled={busy}
            onClick={() =>
              navigateSafely(() => {
                const value = blank();
                startEditor(value, value);
              })
            }
          >
            <Plus size={16} />
            新建模板
          </button>
          <input
            ref={upload}
            type="file"
            accept=".txt,.md,.html,.htm,.png,.jpg,.jpeg,.webp"
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              if (files.length) void receiveFiles(files);
            }}
          />
        </div>
      </header>
      {error && (
        <p role="alert" className="template-message error">
          {error}
        </p>
      )}
      {(operation === "importing" || operation === "recognizing") && (
        <p role="status" className="template-message">
          {operation === "recognizing"
            ? "AI 正在识别邮件截图…"
            : "正在读取模板文件…"}
        </p>
      )}
      <div className="templates-workspace">
        <section
          className="template-library"
          aria-labelledby="template-library-title"
        >
          <div className="template-library-toolbar">
            <h2 id="template-library-title">
              模板库 <span className="heading-count">{templates.length}</span>
            </h2>
            <label className="template-search">
              <Search size={15} aria-hidden="true" />
              <input
                aria-label="搜索模板"
                placeholder="搜索模板"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <div
              className="template-filters"
              role="group"
              aria-label="模板状态"
            >
              {filters.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="template-list">
            {visible.map((template) => (
              <button
                key={template.id}
                type="button"
                className="template-item"
                aria-current={
                  (draft ? draft.id : selected?.id) === template.id
                    ? "true"
                    : undefined
                }
                disabled={busy}
                onClick={() => {
                  if ((draft ? draft.id : selected?.id) !== template.id)
                    selectTemplate(template.id);
                }}
              >
                <FileText
                  size={18}
                  className="template-item-icon"
                  aria-hidden="true"
                />
                <span className="template-item-copy">
                  <strong title={template.name}>{template.name}</strong>
                  <span>{template.subject || template.body}</span>
                </span>
                <TemplateStatus enabled={template.enabled} />
              </button>
            ))}
            {!visible.length && (
              <p className="template-list-empty">
                {templates.length ? "没有符合条件的模板" : "暂无模板"}
              </p>
            )}
          </div>
        </section>
        <section
          className="template-document"
          aria-labelledby="template-document-title"
        >
          {draft ? (
            <form
              className="template-editor"
              key={draft.id}
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <header className="template-document-header">
                <h2 id="template-document-title">
                  {existing ? "编辑模板" : "新建模板"}
                </h2>
                <div className="template-actions">
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() =>
                      navigateSafely(() => {
                        setEditor(undefined);
                        setError("");
                      })
                    }
                  >
                    取消
                  </button>
                  <button className="button primary" disabled={busy || !dirty}>
                    {operation === "saving" ? "保存中…" : "保存模板"}
                  </button>
                </div>
              </header>
              <div className="template-editor-fields">
                <label>
                  模板名称
                  <input
                    autoFocus
                    required
                    maxLength={200}
                    value={draft.name}
                    disabled={busy}
                    onChange={(e) => updateDraft({ name: e.target.value })}
                  />
                </label>
                <label>
                  邮件主题
                  <input
                    maxLength={300}
                    value={draft.subject}
                    disabled={busy}
                    onChange={(e) => updateDraft({ subject: e.target.value })}
                  />
                </label>
                <label className="template-editor-body">
                  邮件正文
                  <textarea
                    required
                    maxLength={20000}
                    value={draft.body}
                    disabled={busy}
                    onChange={(e) => updateDraft({ body: e.target.value })}
                  />
                </label>
                <label className="template-toggle">
                  <input
                    type="checkbox"
                    role="switch"
                    checked={draft.enabled}
                    disabled={busy}
                    onChange={(e) => updateDraft({ enabled: e.target.checked })}
                  />
                  参与 AI 写信
                </label>
              </div>
            </form>
          ) : selected ? (
            <>
              <header className="template-document-header">
                <div className="template-document-title">
                  <h2 id="template-document-title" title={selected.name}>
                    {selected.name}
                  </h2>
                  <TemplateStatus enabled={selected.enabled} />
                </div>
                <div className="template-actions">
                  <button
                    type="button"
                    className="text-button template-delete"
                    disabled={busy}
                    onClick={() => setDeleting(selected)}
                  >
                    删除模板
                  </button>
                  <button
                    type="button"
                    className="button template-edit"
                    disabled={busy}
                    onClick={() => {
                      setSelectedId(selected.id);
                      startEditor(selected, selected);
                    }}
                  >
                    编辑模板
                  </button>
                </div>
              </header>
              <div className="template-preview" key={selected.id}>
                <div className="template-preview-subject">
                  <h3>邮件主题</h3>
                  <p>{selected.subject || "无主题"}</p>
                </div>
                <h3>邮件正文</h3>
                <div className="template-preview-body">{selected.body}</div>
              </div>
            </>
          ) : (
            <div className="template-empty">
              <FileText size={32} aria-hidden="true" />
              <h2 id="template-document-title">暂无邮件模板</h2>
              <p>新建模板，或上传文件和截图导入。</p>
            </div>
          )}
        </section>
      </div>
      {deleting && (
        <Dialog
          title="删除模板"
          close={() => {
            if (!busy) setDeleting(undefined);
          }}
        >
          <p className="template-delete-copy">确定删除「{deleting.name}」？</p>
          <div className="dialog-footer">
            <button
              className="button"
              disabled={busy}
              onClick={() => setDeleting(undefined)}
            >
              取消
            </button>
            <button
              className="button danger"
              disabled={busy}
              onClick={() => void remove()}
            >
              {operation === "deleting" ? "正在删除…" : "删除模板"}
            </button>
          </div>
        </Dialog>
      )}
      {dragging && (
        <div className="template-drop-overlay" role="status">
          <Upload size={32} aria-hidden="true" />
          <strong>松开以上传模板</strong>
        </div>
      )}
    </div>
  );
}
