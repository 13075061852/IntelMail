import { FileText, Loader2, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  type Customer,
  type CustomerInput,
  type ImportAnalysis,
} from "../../../shared/domain";
import { importCustomersFromRows } from "../../../shared/customers/import-analysis";
import { importCounts } from "../../../shared/customers/import";
import { Select } from "../../components/Select";

function MissingEmails({ rows }: { rows: { index: number; label: string }[] }) {
  const [page, setPage] = useState(0);
  const size = 50;
  const pages = Math.ceil(rows.length / size);
  const current = Math.min(page, pages - 1);
  return (
    <details>
      <summary>待补充邮箱 · {rows.length}</summary>
      {rows.slice(current * size, (current + 1) * size).map((row) => (
        <div key={row.index}>
          第 {row.index + 2} 行 · {row.label}
        </div>
      ))}
      {pages > 1 && (
        <div className="action-row">
          <button
            type="button"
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
            type="button"
            className="button"
            disabled={current + 1 === pages}
            onClick={() => setPage(current + 1)}
          >
            下一页
          </button>
        </div>
      )}
    </details>
  );
}
export function ImportCustomers({
  selectFixed,
  fixedPath,
  existing,
  submit,
  close,
}: {
  selectFixed: () => Promise<{ path: string; imported: number }>;
  fixedPath?: string;
  existing: Customer[];
  submit: (
    customers: CustomerInput[],
    overwrite?: ("name" | "website" | "country" | "contact" | "industry")[],
  ) => Promise<void>;
  close: () => void;
}) {
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [mapping, setMapping] = useState<ImportAnalysis["mapping"]>();
  const [fileName, setFileName] = useState("");
  const [path, setPath] = useState(fixedPath ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [overwrite, setOverwrite] = useState<
    ("name" | "website" | "country" | "contact" | "industry")[]
  >([]);
  const [result, setResult] = useState<{
    duplicates: number;
    added: number;
  }>();
  const parser = useRef<Worker | undefined>(undefined);
  const [parsePhase, setParsePhase] = useState<"read" | "mapping">();
  useEffect(() => () => parser.current?.terminate(), []);
  const customers = useMemo(
    () => (mapping ? importCustomersFromRows(rows, mapping) : []),
    [rows, mapping],
  );
  const missing = useMemo(
    () =>
      customers.flatMap((c, index) =>
        c.email ? [] : [{ index, label: c.name || c.contact || "未命名" }],
      ),
    [customers],
  );
  // Counted against the list as it was before the import, so the numbers stay put afterwards.
  const counts = useMemo(
    () => result ?? importCounts(customers, existing),
    [result, customers, existing],
  );
  const importError = (e: unknown) =>
    (e instanceof Error ? e.message : String(e)).replace(
      /^Error invoking remote method '[^']+': (?:Error: )?/,
      "",
    );
  function cancelParse() {
    parser.current?.terminate();
    parser.current = undefined;
    setParsePhase(undefined);
    setBusy(false);
  }
  function choose(file: File) {
    if (busy && !parser.current) return;
    parser.current?.terminate();
    setBusy(true);
    setParsePhase("read");
    setError("");
    setMapping(undefined);
    setRows([]);
    setFileName("");
    setDone(false);
    setResult(undefined);
    try {
      const worker = new Worker(
        new URL("./customer-import.worker.ts", import.meta.url),
      );
      parser.current = worker;
      worker.onmessage = ({ data }) => {
        if (parser.current !== worker) return;
        if (data.phase === "mapping") {
          setParsePhase("mapping");
          return;
        }
        if (data.error) setError(data.error);
        else {
          setRows(data.rows);
          setFileName(file.name);
          setMapping(data.mapping);
        }
        cancelParse();
      };
      worker.onerror = () => {
        if (parser.current !== worker) return;
        setError("无法解析客户名单，请重试");
        cancelParse();
      };
      worker.postMessage(file);
    } catch (error) {
      setError(importError(error));
      cancelParse();
    }
  }
  async function confirm() {
    if (!customers.length) return;
    setBusy(true);
    setError("");
    const resultCounts = importCounts(customers, existing);
    try {
      await submit(customers, overwrite);
      setResult(resultCounts);
      setDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="import-ai-form">
      <div className="import-fixed-row">
        <input
          className="import-fixed-path"
          aria-label="固定名单文件路径"
          readOnly
          value={path}
          placeholder="尚未选择名单文件"
          title={path || "尚未选择名单文件"}
        />
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() =>
            void selectFixed()
              .then((result) => setPath(result.path))
              .catch((e) =>
                setError(e instanceof Error ? e.message : String(e)),
              )
          }
        >
          <FileText size={15} />
          选择文件
        </button>
      </div>
      <label className="import-dropzone">
        <input
          type="file"
          accept=".csv,.xlsx"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void choose(file);
            e.target.value = "";
          }}
        />
        <FileText size={22} />
        <strong>{fileName || "选择客户名单文件"}</strong>
        <span>.xlsx / .csv</span>
      </label>
      {busy && (
        <div className="task-indicator">
          <Loader2 size={15} className="spin" />
          <span role="status">
            {parsePhase === "read"
              ? "正在读取名单文件…"
              : parsePhase === "mapping"
                ? "正在识别客户字段…"
                : "正在保存客户…"}
          </span>
          {parsePhase && (
            <button type="button" className="button" onClick={cancelParse}>
              取消读取
            </button>
          )}
        </div>
      )}
      {error && <div className="warning">{error}</div>}
      {mapping && !busy && (
        <div className="import-ai-result">
          <div className="form-grid">
            {Object.entries({
              name: "公司名称",
              email: "邮箱",
              website: "网站",
              contact: "联系人",
              country: "国家",
              industry: "行业",
            }).map(([key, label]) => (
              <label key={key}>
                {label}
                <Select
                  value={mapping[key as keyof typeof mapping] || ""}
                  onChange={(value) => {
                    setDone(false);
                    setResult(undefined);
                    setMapping({ ...mapping, [key]: value || null });
                  }}
                  options={[
                    { value: "", label: "不映射" },
                    ...Object.keys(rows[0] || {}).map((value) => ({
                      value,
                      label: value,
                    })),
                  ]}
                />
              </label>
            ))}
          </div>
          <details>
            <summary>重复客户更新字段</summary>
            <div className="action-row">
              {(
                ["name", "website", "contact", "country", "industry"] as const
              ).map((key) => (
                <label className="inline-check" key={key}>
                  <input
                    type="checkbox"
                    checked={overwrite.includes(key)}
                    onChange={(e) =>
                      setOverwrite(
                        e.target.checked
                          ? [...overwrite, key]
                          : overwrite.filter((v) => v !== key),
                      )
                    }
                  />
                  {
                    {
                      name: "公司",
                      website: "网站",
                      contact: "联系人",
                      country: "国家",
                      industry: "行业",
                    }[key]
                  }
                </label>
              ))}
            </div>
          </details>
          <div className="import-preview">
            <table>
              <thead>
                <tr>
                  <th>公司</th>
                  <th>邮箱</th>
                  <th>联系人</th>
                  <th>网站</th>
                </tr>
              </thead>
              <tbody>
                {customers.slice(0, 10).map((c, index) => (
                  <tr key={index}>
                    <td>{c.name}</td>
                    <td>{c.email || "未识别"}</td>
                    <td>{c.contact}</td>
                    <td>{c.website}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {missing.length > 0 && <MissingEmails rows={missing} />}

          <div className="import-ai-summary">
            <Sparkles size={16} />
            <span className="import-ai-stats">
              <span>
                导入 <b>{rows.length}</b> 行
              </span>
              <span>
                重复 <b>{counts.duplicates}</b>
              </span>
              <span>
                新增 <b>{counts.added}</b>
              </span>
            </span>
          </div>
          {!!missing.length && (
            <p className="subtle-note">
              {missing.length}{" "}
              条暂未识别到有效邮箱：仍会保存资料，但不能发送邮件。
            </p>
          )}
        </div>
      )}
      <div className="dialog-footer">
        <button type="button" className="button" onClick={close}>
          关闭
        </button>
        <button
          type="button"
          className="button primary"
          disabled={busy || !customers.length || done}
          onClick={() => void confirm()}
        >
          <Sparkles size={15} />
          确认导入
        </button>
      </div>
    </div>
  );
}
