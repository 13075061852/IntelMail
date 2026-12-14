import { watchFile, unwatchFile } from "node:fs";
import { stat } from "node:fs/promises";
import { Worker } from "node:worker_threads";
import { applyCommand, type CustomerInput } from "../../shared/domain.js";
import type { Store } from "../store.js";

const fingerprintKey = "customer-import-fingerprint";

export class CustomerImportWatcher {
  private running = false;
  private path = "";
  private watching = false;
  private revision = 0;
  private rerun = false;
  private worker?: Worker;
  private lastAt?: string;
  private added = 0;
  private error?: string;

  constructor(
    private store: Store,
    private changed: () => void,
  ) {}

  status() {
    return {
      path: this.path,
      running: this.running,
      paused: !!this.store.settings().customerImportPaused,
      lastAt: this.lastAt,
      added: this.added,
      error: this.error,
    };
  }

  async control(action: "retry" | "pause" | "resume" | "remove") {
    if (action === "remove") {
      this.stop();
      this.path = "";
      this.store.clearRuntimeCache(fingerprintKey);
    } else if (action === "pause") {
      this.cancel();
    }
    const settings = this.store.settings();
    if (action !== "retry") settings.customerImportPaused = action === "pause";
    if (action === "remove") settings.customerImportPath = "";
    this.store.saveSettings(settings, this.store.snapshot().queuePaused);
    if (action === "retry") this.store.clearRuntimeCache(fingerprintKey);
    if (action === "retry" || action === "resume")
      await this.import(action === "retry");
    return this.status();
  }

  start(path: string | undefined) {
    if (path) {
      this.setPath(path);
      void this.import();
    }
  }

  restore(path: string | undefined) {
    this.stop();
    this.path = "";
    this.added = 0;
    this.error = this.lastAt = undefined;
    this.store.clearRuntimeCache(fingerprintKey);
    this.start(path);
  }

  setPath(path: string) {
    const next = path.trim();
    if (!next || (next === this.path && this.watching)) return;
    this.stop();
    this.path = next;
    this.watching = true;
    watchFile(this.path, { interval: 3000 }, (current, previous) => {
      if (
        current.mtimeMs !== previous.mtimeMs ||
        current.size !== previous.size
      )
        void this.import();
    });
  }

  private cancel() {
    this.revision++;
    this.rerun = false;
    void this.worker?.terminate();
  }

  stop() {
    this.cancel();
    if (this.watching) unwatchFile(this.path);
    this.watching = false;
  }

  private parse(path: string) {
    const worker = new Worker(new URL("./import-worker.js", import.meta.url), {
      workerData: path,
    });
    this.worker = worker;
    return new Promise<CustomerInput[]>((resolve, reject) => {
      worker.once(
        "message",
        (result: { customers?: CustomerInput[]; error?: string }) => {
          if (result.customers) resolve(result.customers);
          else reject(new Error(result.error || "无法读取客户名单"));
        },
      );
      worker.once("error", reject);
      worker.once("exit", () => reject(new Error("名单读取已结束")));
    }).finally(() => {
      if (this.worker === worker) this.worker = undefined;
      void worker.terminate();
    });
  }

  async import(once = false) {
    if (!this.watching || (!once && this.store.settings().customerImportPaused))
      return 0;
    if (this.running) {
      this.rerun = true;
      return 0;
    }
    const path = this.path;
    const revision = this.revision;
    this.running = true;
    this.error = undefined;
    this.changed();
    try {
      const current = await stat(path);
      if (revision !== this.revision || this.store.snapshot().demo) return 0;
      const fingerprint = JSON.stringify([path, current.mtimeMs, current.size]);
      if (fingerprint === this.store.runtimeCache(fingerprintKey)) return 0;
      const customers = await this.parse(path);
      if (revision !== this.revision) return 0;
      const latest = await stat(path);
      if (revision !== this.revision) return 0;
      if (latest.mtimeMs !== current.mtimeMs || latest.size !== current.size) {
        this.rerun = true;
        return 0;
      }
      if (!customers.length) throw new Error("文件中没有可导入的客户");
      const before = this.store.snapshot();
      if (before.demo) return 0;
      const next = applyCommand(before, { type: "import", customers });
      this.store.save(next);
      this.store.saveRuntimeCache(fingerprintKey, fingerprint);
      this.lastAt = new Date().toISOString();
      this.added = Math.max(0, next.customers.length - before.customers.length);
      return this.added;
    } catch (error) {
      if (revision === this.revision) {
        this.error =
          (error as NodeJS.ErrnoException)?.code === "ENOENT"
            ? "名单文件不存在"
            : error instanceof Error
              ? error.message
              : String(error);
        this.lastAt = new Date().toISOString();
      }
      return 0;
    } finally {
      this.running = false;
      this.changed();
      if (this.rerun) {
        this.rerun = false;
        void this.import();
      }
    }
  }
}
