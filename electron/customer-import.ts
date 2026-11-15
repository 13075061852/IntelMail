import { existsSync, watchFile, unwatchFile } from "node:fs";
import { stat } from "node:fs/promises";
import ExcelJS from "exceljs";
import { applyCommand } from "../shared/domain.js";
import {
  inferImportMapping,
  importCustomersFromRows,
  uniqueImportHeaders,
} from "../shared/import-analysis.js";
import type { Store } from "./store.js";

export class CustomerImportWatcher {
  private running = false;
  private lastMtime = 0;
  private path = "";
  private lastAt?: string;
  private added = 0;
  private error?: string;
  status() {
    return {
      path: this.path,
      running: this.running,
      paused: !!this.store.get().settings.customerImportPaused,
      lastAt: this.lastAt,
      added: this.added,
      error: this.error,
    };
  }
  async control(action: "retry" | "pause" | "resume" | "remove") {
    if (action === "remove") {
      this.stop();
      this.path = "";
    }
    this.store.mutate((s) => {
      s.settings.customerImportPaused = action === "pause";
      if (action === "remove") s.settings.customerImportPath = "";
    });
    if (action === "retry" || action === "resume") {
      this.lastMtime = 0;
      await this.import();
    }
    return this.status();
  }
  constructor(
    private store: Store,
    private changed: () => void,
  ) {}
  start(path: string | undefined) {
    if (path) {
      this.setPath(path);
      void this.import();
    }
  }
  setPath(path: string) {
    const next = path.trim();
    if (!next || next === this.path) return;
    if (this.path) unwatchFile(this.path);
    this.path = next;
    this.lastMtime = 0;
    watchFile(this.path, { interval: 3000 }, (current, previous) => {
      if (current.mtimeMs !== previous.mtimeMs) void this.import();
    });
  }
  stop() {
    if (this.path) unwatchFile(this.path);
  }
  async import() {
    if (
      this.running ||
      !this.path ||
      this.store.get().settings.customerImportPaused
    )
      return 0;
    if (!existsSync(this.path)) {
      this.error = "名单文件不存在";
      this.lastAt = new Date().toISOString();
      this.changed();
      return 0;
    }
    this.running = true;
    try {
      const currentMtime = (await stat(this.path)).mtimeMs;
      if (currentMtime === this.lastMtime || this.store.get().demo) return 0;
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(this.path);
      const sheet = workbook.worksheets[0];
      if (!sheet) return 0;
      const headers = uniqueImportHeaders(
        Array.from(
          { length: sheet.columnCount },
          (_, i) => sheet.getRow(1).getCell(i + 1).text,
        ),
      );
      const rows: Record<string, string>[] = [];
      sheet.eachRow((row, rowNumber) => {
        if (rowNumber > 1)
          rows.push(
            Object.fromEntries(
              headers.map((header, index) => [
                header,
                row.getCell(index + 1).text,
              ]),
            ),
          );
      });
      const customers = importCustomersFromRows(
        rows,
        inferImportMapping(rows).mapping,
      );
      if (!customers.length) throw new Error("文件中没有可导入的客户");
      const before = this.store.get().customers.length;
      const next = applyCommand(this.store.get(), {
        type: "import",
        customers,
      });
      this.store.save(next);
      this.lastMtime = currentMtime;
      this.error = undefined;
      this.lastAt = new Date().toISOString();
      this.added = Math.max(0, next.customers.length - before);
      this.changed();
      return this.added;
    } catch (error) {
      this.error = error instanceof Error ? error.message : "导入失败";
      this.lastAt = new Date().toISOString();
      this.changed();
      return 0;
    } finally {
      this.running = false;
    }
  }
}
