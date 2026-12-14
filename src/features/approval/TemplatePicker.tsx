import { useMemo, useState } from "react";
import { Sparkles } from "lucide-react";
import { Select } from "../../components/Select";
import {
  contentLanguage,
  contentLanguageOptions,
  type ContentLanguage,
} from "../../../shared/content-languages";
import {
  canShareColumn,
  extraColumnLimit,
  extraRowLimit,
  extraCellLimit,
  extraDataLimit,
} from "../../../shared/customers/research-fields";
import type { Customer } from "../../../shared/domain";
import type { EmailTemplate } from "../../../shared/composer/email-templates";
import "./template-picker.css";

const lastTemplateSelectionKey = "intelmail.lastTemplateSelection";
function remembered(templates: EmailTemplate[]) {
  const enabled = new Set(templates.map((template) => template.id));
  try {
    return (localStorage.getItem(lastTemplateSelectionKey) ?? "")
      .split(",")
      .filter((id) => enabled.has(id));
  } catch {
    return [];
  }
}

export function TemplatePicker({
  templates,
  customers,
  readyGenerateIds,
  running,
  close,
  generate,
}: {
  templates: EmailTemplate[];
  customers: Customer[];
  readyGenerateIds: string[];
  running?: boolean;
  close: () => void;
  generate: (
    ids: string[],
    templates: string[],
    language: ContentLanguage | undefined,
    fields: string[],
  ) => void;
}) {
  const enabled = templates.filter((t) => t.enabled);
  const [selectedTemplateIds, setSelectedTemplateIds] = useState(() =>
    remembered(enabled),
  );
  const [previewTemplateId, setPreviewTemplateId] = useState(
    selectedTemplateIds[0] ?? enabled[0]?.id,
  );
  const [outreachLanguage, setOutreachLanguage] = useState("");
  const [extraFields, setExtraFields] = useState<string[]>([]);
  const { columns, hasArchived } = useMemo(() => {
    const ids = new Set(readyGenerateIds);
    const fields = new Set<string>();
    let hasArchived = false;
    for (const customer of customers) {
      if (!ids.has(customer.id)) continue;
      if (customer.sourceIdentityChanged) {
        hasArchived = true;
        continue;
      }
      for (const row of customer.sourceRows ?? [])
        for (const key of Object.keys(row))
          if (canShareColumn(key) && row[key]?.trim()) fields.add(key);
    }
    return { columns: [...fields], hasArchived };
  }, [customers, readyGenerateIds]);
  return (
    <div className="template-select-dialog">
      <p className="confirm-copy">
        请选择本次开发信要遵循的模板，可选择一个或多个。模板中的结构、字数、语气和写作要求会作为本次生成的强制参考。
      </p>
      {enabled.length ? (
        <div className="template-selection-workspace">
          <div
            className="template-selection-list"
            role="group"
            aria-label="可用邮件模板"
          >
            {enabled.map((template) => {
              const checked = selectedTemplateIds.includes(template.id);
              const previewing = previewTemplateId === template.id;
              return (
                <div
                  key={template.id}
                  className={`template-selection-item${previewing ? " previewing" : ""}`}
                >
                  <input
                    type="checkbox"
                    aria-label={`选用模板：${template.name}`}
                    checked={checked}
                    onChange={(event) => {
                      const include = event.currentTarget.checked;
                      setSelectedTemplateIds((current) =>
                        include
                          ? [...current, template.id]
                          : current.filter((id) => id !== template.id),
                      );
                    }}
                  />
                  <button
                    type="button"
                    className="template-selection-open"
                    aria-pressed={previewing}
                    onClick={() => setPreviewTemplateId(template.id)}
                  >
                    <strong>{template.name}</strong>
                    <span>{template.subject || "无固定主题"}</span>
                  </button>
                </div>
              );
            })}
          </div>
          <div className="template-selection-preview" key={previewTemplateId}>
            {(() => {
              const template = enabled.find(
                (item) => item.id === previewTemplateId && item.enabled,
              );
              return template ? (
                <>
                  <div className="template-preview-heading">
                    <span>模板内容</span>
                    {selectedTemplateIds.includes(template.id) && (
                      <em>已选择</em>
                    )}
                  </div>
                  <h3>{template.name}</h3>
                  <dl>
                    <dt>邮件主题</dt>
                    <dd>{template.subject || "无固定主题"}</dd>
                  </dl>
                  <dl className="template-preview-body">
                    <dt>邮件正文与要求</dt>
                    <dd>{template.body}</dd>
                  </dl>
                </>
              ) : (
                <p className="muted">请从左侧选择一个模板查看内容。</p>
              );
            })()}
          </div>
        </div>
      ) : (
        <p className="warning" role="alert">
          当前没有已启用的邮件模板，请先在“邮件模板”中创建并启用模板。
        </p>
      )}
      <details className="generation-privacy">
        <summary>
          本次发送给 AI 的资料 · 额外表格列 {extraFields.length} 项
        </summary>
        <p>
          将使用客户名称、邮箱、网站、联系人、国家和行业，结合公开检索、发信资料、产品信息、所选模板、已有研究和同一客户的写信记录生成草稿。公开检索会使用企业、联系人和网站等线索。
        </p>
        {hasArchived && <p>客户身份曾变化，相关原始表格行已排除。</p>}
        {columns.length > 0 ? (
          <>
            <p>
              可选原表字段仅本次生效。每位客户最多 {extraRowLimit} 行，每格最多{" "}
              {extraCellLimit} 字，合计不超过 {extraDataLimit}{" "}
              字。请勿勾选无关的个人或保密信息。
            </p>
            <div className="generation-columns">
              {columns.map((column) => {
                const checked = extraFields.includes(column);
                return (
                  <label key={column}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={
                        !checked && extraFields.length >= extraColumnLimit
                      }
                      onChange={() =>
                        setExtraFields((current) =>
                          current.includes(column)
                            ? current.filter((value) => value !== column)
                            : [...current, column],
                        )
                      }
                    />
                    {column}
                  </label>
                );
              })}
            </div>
          </>
        ) : (
          <p>不会附带额外表格数据。</p>
        )}
      </details>
      <div className="dialog-footer">
        <Select
          className="outreach-language"
          ariaLabel="开发信语言"
          options={[
            { value: "", label: "跟随邮件设置" },
            ...contentLanguageOptions,
          ]}
          value={outreachLanguage}
          onChange={setOutreachLanguage}
        />
        <button className="button" onClick={close}>
          取消
        </button>
        <button
          className="button primary"
          disabled={!selectedTemplateIds.length || !readyGenerateIds.length}
          onClick={() => {
            const ids = readyGenerateIds;
            const templates = selectedTemplateIds;
            try {
              localStorage.setItem(
                lastTemplateSelectionKey,
                templates.join(","),
              );
            } catch {
              /* The selection still works without persistent preferences. */
            }
            close();
            generate(
              ids,
              templates,
              outreachLanguage
                ? contentLanguage.parse(outreachLanguage)
                : undefined,
              extraFields.filter((key) => columns.includes(key)),
            );
          }}
        >
          <Sparkles size={15} />
          {running ? "追加到写信队列" : "开始写信"}
        </button>
      </div>
    </div>
  );
}
