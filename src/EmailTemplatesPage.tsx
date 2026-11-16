import { useEffect, useRef, useState } from "react";
import { ClipboardPaste, FileText, Plus, Upload, Trash2 } from "lucide-react";
import type { Command } from "../shared/domain";
import {
  emailTemplateSchema,
  type EmailTemplate,
} from "../shared/email-templates";
import { navigateSafely, useUnsaved } from "./UnsavedChanges";
import "./email-templates.css";
import { api } from "./bridge";

const blank = (): EmailTemplate => ({
  id: crypto.randomUUID(),
  name: "",
  subject: "",
  body: "",
  enabled: true,
  updatedAt: new Date().toISOString(),
});

export function EmailTemplatesPage({
  templates,
  command,
}: {
  templates: EmailTemplate[];
  command: (command: Command) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<EmailTemplate>();
  const [baseline, setBaseline] = useState("");
  const [busy, setBusy] = useState(false);
  const [recognizing, setRecognizing] = useState(false);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const importing = useRef(false);
  const dragDepth = useRef(0);
  const upload = useRef<HTMLInputElement>(null);
  const dirty = !!draft && JSON.stringify(draft) !== baseline;
  const open = (value: EmailTemplate) => {
    setDraft({ ...value });
    setBaseline(JSON.stringify(value));
    setError("");
  };
  const save = async () => {
    if (!draft || busy) return false;
    const parsed = emailTemplateSchema.safeParse(draft);
    if (!parsed.success) {
      setError("请填写模板名称和正文，正文最多 20,000 字。");
      return false;
    }
    setBusy(true);
    try {
      const ok = await command({
        type: "template-save",
        template: parsed.data,
      });
      if (ok) {
        setDraft(parsed.data);
        setBaseline(JSON.stringify(parsed.data));
        setError("");
      }
      return ok;
    } finally {
      setBusy(false);
    }
  };
  useUnsaved(dirty, save);
  const importFile = async (file: File) => {
    if (busy || importing.current) return;
    importing.current = true;
    setBusy(true);
    setError("");
    try {
      if (
        /^image\/(png|jpeg|webp)$/.test(file.type) ||
        /\.(png|jpe?g|webp)$/i.test(file.name)
      ) {
        if (file.size > 10 * 1024 * 1024) throw new Error("截图不能超过 10 MB");
        setRecognizing(true);
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error("无法读取图片"));
          reader.readAsDataURL(file);
        });
        const result = await api.recognizeTemplateImage({ dataUrl });
        open({ ...blank(), ...result });
        setBaseline("");
        return;
      }
      if (!/\.(txt|md|html?)$/i.test(file.name))
        throw new Error("支持 PNG、JPG、WebP、TXT、Markdown 和 HTML 文件");
      if (file.size > 1024 * 1024) throw new Error("文件不能超过 1 MB");
      let body = await file.text();
      let subject = "";
      if (/\.html?$/i.test(file.name)) {
        const doc = new DOMParser().parseFromString(body, "text/html");
        subject = doc.title;
        doc
          .querySelectorAll("script,style,iframe,object,head")
          .forEach((n) => n.remove());
        doc.querySelectorAll("br").forEach((n) => n.replaceWith("\n"));
        doc
          .querySelectorAll("p,div,tr,li,h1,h2,h3")
          .forEach((n) => n.append("\n"));
        body = doc.body.textContent ?? "";
      }
      body = body.trim();
      if (!body || body.length > 20000)
        throw new Error("模板正文不能为空，且不能超过 20,000 字");
      const value = {
        ...blank(),
        name: file.name.replace(/\.[^.]+$/, "").slice(0, 200),
        subject: subject.slice(0, 300),
        body,
      };
      open(value);
      setBaseline("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "上传失败");
    } finally {
      importing.current = false;
      setBusy(false);
      setRecognizing(false);
    }
  };
  const receiveFiles = (files: File[]) => {
    if (busy || importing.current) return;
    if (files.length !== 1) {
      setError("每次请上传一张截图或一个模板文件");
      return;
    }
    navigateSafely(() => void importFile(files[0]));
  };
  const pasteImage = async () => {
    try {
      const items = await navigator.clipboard.read();
      const files: File[] = [];
      for (const item of items) {
        const type = item.types.find((t) => /^image\/(png|jpeg|webp)$/.test(t));
        if (!type) continue;
        const blob = await item.getType(type);
        files.push(
          new File([blob], `clipboard.${type.split("/")[1]}`, { type }),
        );
      }
      if (!files.length) {
        setError("剪贴板中没有图片，请先复制截图");
        return;
      }
      receiveFiles(files);
    } catch {
      setError("无法读取剪贴板，请在当前页面按 Ctrl+V 粘贴截图");
    }
  };
  useEffect(() => {
    const hasFiles = (event: DragEvent) =>
      event.dataTransfer?.types.includes("Files");
    const enter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth.current++;
      if (!busy) setDragging(true);
    };
    const over = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer)
        event.dataTransfer.dropEffect = busy ? "none" : "copy";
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
      receiveFiles(Array.from(event.dataTransfer?.files ?? []));
    };
    const paste = (event: ClipboardEvent) => {
      const images = Array.from(event.clipboardData?.items ?? [])
        .filter(
          (item) => item.kind === "file" && item.type.startsWith("image/"),
        )
        .map((item) => item.getAsFile())
        .filter((file): file is File => !!file);
      if (!images.length) return;
      event.preventDefault();
      receiveFiles(images);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
      window.removeEventListener("paste", paste);
    };
  });
  return (
    <div className="form-page templates-page">
      {dragging && (
        <div className="template-drop-overlay" role="status">
          <Upload size={32} />
          <strong>松开以上传模板</strong>
        </div>
      )}
      <div className="page-heading">
        <h1>邮件模板</h1>
        <div className="template-actions">
          <button
            disabled={busy}
            onClick={() => navigateSafely(() => upload.current?.click())}
          >
            <Upload size={16} />
            上传模板
          </button>
          <button disabled={busy} onClick={() => void pasteImage()}>
            <ClipboardPaste size={16} />
            粘贴截图
          </button>
          <button
            className="primary"
            disabled={busy}
            onClick={() => navigateSafely(() => open(blank()))}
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
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void importFile(file);
            }}
          />
        </div>
      </div>
      {recognizing && (
        <div role="status" className="template-recognition-status">
          AI 正在识别邮件截图…
        </div>
      )}
      {error && (
        <div role="alert" className="template-error">
          {error}
        </div>
      )}
      <div className="templates-layout">
        <section className="template-library" aria-label="模板列表">
          <div className="template-list-title">
            全部模板 <span>{templates.length}</span>
          </div>
          {!templates.length && (
            <div className="template-empty">
              <FileText size={28} />
              <span>暂无模板</span>
            </div>
          )}
          {templates.map((t) => (
            <button
              key={t.id}
              className={`template-item ${draft?.id === t.id ? "selected" : ""}`}
              disabled={busy}
              onClick={() => navigateSafely(() => open(t))}
            >
              <strong>{t.name}</strong>
              <span>{t.enabled ? "已启用" : "已停用"}</span>
              <p>{t.subject || t.body}</p>
            </button>
          ))}
        </section>
        <section className="template-editor">
          {draft ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <div className="template-editor-heading">
                <h2>
                  {templates.some((t) => t.id === draft.id)
                    ? "编辑模板"
                    : "新建模板"}
                </h2>
                <label className="template-toggle">
                  <input
                    type="checkbox"
                    checked={draft.enabled}
                    disabled={busy}
                    onChange={(e) =>
                      setDraft({ ...draft, enabled: e.target.checked })
                    }
                  />
                  参与 AI 写信
                </label>
              </div>
              <label>
                模板名称
                <input
                  required
                  maxLength={200}
                  value={draft.name}
                  disabled={busy}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              <label>
                邮件主题
                <input
                  maxLength={300}
                  value={draft.subject}
                  disabled={busy}
                  onChange={(e) =>
                    setDraft({ ...draft, subject: e.target.value })
                  }
                />
              </label>
              <label>
                邮件正文
                <textarea
                  required
                  maxLength={20000}
                  rows={16}
                  value={draft.body}
                  disabled={busy}
                  onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                />
              </label>
              <div className="template-actions">
                <button className="primary" disabled={busy}>
                  {busy ? "保存中…" : "保存模板"}
                </button>
                {templates.some((t) => t.id === draft.id) && (
                  <button
                    type="button"
                    className="danger"
                    disabled={busy}
                    onClick={async () => {
                      if (!window.confirm(`删除模板“${draft.name}”？`)) return;
                      setBusy(true);
                      try {
                        if (
                          await command({
                            type: "template-delete",
                            id: draft.id,
                          })
                        ) {
                          setDraft(undefined);
                          setBaseline("");
                        }
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <Trash2 size={16} />
                    删除模板
                  </button>
                )}
              </div>
            </form>
          ) : (
            <div className="template-empty">
              <FileText size={32} />
              <span>选择或新建模板</span>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
