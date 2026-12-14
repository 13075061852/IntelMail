import { DatabaseSync } from "node:sqlite";
import { generationConcurrency } from "../shared/composer/generation-progress.js";
import electron from "electron";
const safeStorage = electron.safeStorage;
import { mkdirSync, writeFileSync } from "node:fs";
import {
  recoverInterruptedMail,
  reviewUnboundApprovals,
} from "../shared/mail/interruptions.js";
import { saveRecoveryCopy } from "./workspace/backup-files.js";
import { exportBusiness } from "../shared/backup.js";
import { join } from "node:path";
import {
  readEntities,
  WorkspaceDataError,
  writeEntities,
} from "./workspace/entities.js";
import { editWorkspace } from "../shared/state-edit.js";
import {
  defaultCompany,
  emptyState,
  log,
  type AppState,
  type Settings,
} from "../shared/domain.js";
import { retireGoogleApi, retiredGoogleSecrets } from "./mail/migration.js";
import { isMailQueuePaused } from "../shared/mail/queue.js";
export class Store {
  private db: DatabaseSync;
  private cached?: AppState;
  // Sample edits have no SQLite representation. Import/exit always reads the durable snapshot.
  private preview?: AppState;
  private entitiesReady = false;
  constructor(
    private directory: string,
    private changed: () => void,
  ) {
    this.db = new DatabaseSync(join(directory, "intelmail.sqlite"));
    try {
      this.initialize(directory);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  private initialize(directory: string) {
    const version = Number(
      this.db.prepare("PRAGMA user_version").get()?.user_version,
    );
    if (!Number.isInteger(version) || version < 0 || version > 1)
      throw new WorkspaceDataError("无法识别数据库版本，请使用更新版本打开");
    this.db.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS secrets (id TEXT PRIMARY KEY, value BLOB NOT NULL); CREATE TABLE IF NOT EXISTS mail_bodies (account TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, saved_at INTEGER NOT NULL, PRIMARY KEY(account,id)); CREATE TABLE IF NOT EXISTS mailbox_snapshots (account TEXT PRIMARY KEY, messages TEXT NOT NULL, saved_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS runtime_cache (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    );
    if (
      version === 0 &&
      !this.db.prepare("SELECT id FROM state WHERE id=1").get()
    )
      this.save(emptyState());
    if (version === 0) {
      const previous = this.get();
      const folder = join(directory, "backups");
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, `before-schema-1-${Date.now()}.json`),
        JSON.stringify(exportBusiness(previous)),
        "utf8",
      );
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.db.exec(
          "CREATE TABLE IF NOT EXISTS entities (kind TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(kind,id)); CREATE TABLE IF NOT EXISTS workspace_meta (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL)",
        );
        this.entitiesReady = true;
        const written = writeEntities(this.db, previous);
        this.db.exec("PRAGMA user_version=1; DELETE FROM state; COMMIT");
        this.cached = written;
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    } else {
      this.entitiesReady = true;
      this.cached = undefined;
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.mutate((s) => {
        retireGoogleApi(s);
        s.settings.generationConcurrency = generationConcurrency(
          s.settings.generationConcurrency,
        );
        s.settings.sendScheduleEnabled ??= false;
        s.settings.sendScheduleTime ??= "20:00";
        s.settings.sendBatchMin ??= 10;
        s.settings.sendBatchMax ??= Math.max(10, s.settings.sendBatchMin);
        if (s.settings.sendBatchMax < s.settings.sendBatchMin)
          s.settings.sendBatchMax = s.settings.sendBatchMin;
        if (!s.company.name && !s.company.products && !s.company.signature)
          s.company = { ...defaultCompany };
        else {
          if (s.company.contactName === undefined)
            s.company.contactName = defaultCompany.contactName;
          if (s.company.phone === undefined)
            s.company.phone = defaultCompany.phone;
          if (s.company.address === undefined)
            s.company.address = defaultCompany.address;
        }
        s.queuePaused = true;
        recoverInterruptedMail(s);
        reviewUnboundApprovals(s);
        for (const c of s.customers)
          if (c.status === "rejected") c.status = "new";
        // Older builds persisted sample rows. Never promote them to real customers.
        if (s.demo || s.customers.some((c) => c.id.startsWith("demo-"))) {
          s.customers = s.customers.filter((c) => !c.id.startsWith("demo-"));
          s.demo = false;
          log(s, "退出示例工作区", "已移除旧版本保存的示例客户");
        }
      });
      const remove = this.db.prepare("DELETE FROM secrets WHERE id=?");
      for (const key of retiredGoogleSecrets) remove.run(key);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  get(): AppState {
    return structuredClone(this.snapshot());
  }
  /** Published snapshots are immutable. Call get() before changing workspace data. */
  snapshot(): AppState {
    return this.preview ?? this.businessSnapshot();
  }
  businessSnapshot(): AppState {
    if (!this.cached) {
      if (!this.entitiesReady)
        this.cached = JSON.parse(
          (
            this.db.prepare("SELECT value FROM state WHERE id=1").get() as {
              value: string;
            }
          ).value,
        );
      else this.cached = readEntities(this.db);
    }
    return this.cached!;
  }
  settings(): Settings {
    return structuredClone(this.snapshot().settings);
  }
  queueIsPaused() {
    const state = this.snapshot();
    return isMailQueuePaused(state) || state.demo;
  }
  saveSettings(settings: Settings, queuePaused: boolean) {
    if (this.preview) throw new Error("请先退出示例空间再修改真实设置");
    const next = structuredClone(settings);
    this.db
      .prepare(
        "UPDATE workspace_meta SET value=json_set(value,'$.settings',json(?),'$.queuePaused',json(?)) WHERE id=1",
      )
      .run(JSON.stringify(next), JSON.stringify(queuePaused));
    this.cached = { ...this.snapshot(), settings: next, queuePaused };
    this.changed();
  }
  runtimeCache(key: string): string | undefined {
    return (
      this.db
        .prepare("SELECT value FROM runtime_cache WHERE key=?")
        .get(key) as { value: string } | undefined
    )?.value;
  }
  saveRuntimeCache(key: string, value: string) {
    this.db
      .prepare(
        "INSERT INTO runtime_cache(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(key, value);
  }
  clearRuntimeCache(key: string) {
    this.db.prepare("DELETE FROM runtime_cache WHERE key=?").run(key);
  }
  save(state: AppState) {
    if (state.demo && this.entitiesReady && this.cached && !this.cached.demo) {
      if (
        this.cached.customers.length ||
        state.customers.some((c) => !c.id.startsWith("demo-"))
      )
        throw new Error("示例只能在没有真实客户的工作区中打开");
      this.preview = structuredClone(state);
      this.changed();
      return;
    }
    if (!this.entitiesReady) {
      this.db
        .prepare(
          "INSERT INTO state(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
        )
        .run(JSON.stringify(state));
      this.cached = structuredClone(state);
    } else {
      const ownTransaction = !this.db.isTransaction;
      if (ownTransaction) this.db.exec("BEGIN IMMEDIATE");
      let written: AppState;
      try {
        written = writeEntities(this.db, state, this.businessSnapshot());
        if (ownTransaction) this.db.exec("COMMIT");
      } catch (error) {
        if (ownTransaction) this.db.exec("ROLLBACK");
        throw error;
      }
      this.cached = written;
    }
    this.preview = undefined;
    this.changed();
  }
  backup() {
    const path = join(
      this.directory,
      "backups",
      `workspace-${Date.now()}.json`,
    );
    mkdirSync(join(this.directory, "backups"), { recursive: true });
    saveRecoveryCopy(path, this.businessSnapshot());
    return path;
  }
  mutate(fn: (state: AppState) => void) {
    const original = this.snapshot();
    const next = editWorkspace(original, fn);
    if (next !== original) this.save(next);
  }
  secret(id: string): string | undefined {
    const row = this.db
      .prepare("SELECT value FROM secrets WHERE id=?")
      .get(id) as { value: Uint8Array } | undefined;
    return row ? safeStorage.decryptString(Buffer.from(row.value)) : undefined;
  }
  setSecret(id: string, value: string) {
    this.setSecrets([[id, value]]);
  }
  setSecrets(entries: [string, string][]) {
    if (!safeStorage.isEncryptionAvailable())
      throw new Error("系统安全存储不可用，无法保存凭据");
    const encrypted = entries.map(
      ([id, value]) => [id, safeStorage.encryptString(value)] as const,
    );
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const statement = this.db.prepare(
        "INSERT INTO secrets(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
      );
      for (const [id, value] of encrypted) statement.run(id, value);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  deleteSecret(id: string) {
    this.db.prepare("DELETE FROM secrets WHERE id=?").run(id);
  }
  /** Cached mail bodies so already-read mail opens instantly after a restart. */
  mailBody(account: string, id: string): string | undefined {
    const row = this.db
      .prepare("SELECT body FROM mail_bodies WHERE account=? AND id=?")
      .get(account, id) as { body: string } | undefined;
    return row?.body;
  }
  saveMailBody(account: string, id: string, body: string) {
    this.db
      .prepare(
        "INSERT INTO mail_bodies(account,id,body,saved_at) VALUES(?,?,?,?) ON CONFLICT(account,id) DO UPDATE SET body=excluded.body, saved_at=excluded.saved_at",
      )
      .run(account, id, body, Date.now());
    this.db
      .prepare(
        "DELETE FROM mail_bodies WHERE account=? AND id NOT IN (SELECT id FROM mail_bodies WHERE account=? ORDER BY saved_at DESC LIMIT 40)",
      )
      .run(account, account);
  }
  removeMailBodies(account: string, ids: readonly string[]) {
    const statement = this.db.prepare(
      "DELETE FROM mail_bodies WHERE account=? AND id=?",
    );
    for (const id of ids) statement.run(account, id);
  }
  clearMailBodies() {
    // Disconnect and workspace restore must not leave either content or inbox
    // metadata from a previous account on disk.
    this.db.exec("DELETE FROM mail_bodies; DELETE FROM mailbox_snapshots");
  }
  /** Last inbox metadata per account; bodies stay in the separate bounded cache. */
  mailboxSnapshot(account: string): unknown[] | undefined {
    const row = this.db
      .prepare("SELECT messages FROM mailbox_snapshots WHERE account=?")
      .get(account) as { messages: string } | undefined;
    if (!row) return undefined;
    try {
      const messages = JSON.parse(row.messages);
      return Array.isArray(messages) ? messages : undefined;
    } catch {
      return undefined;
    }
  }
  removeMailboxSnapshot(account: string) {
    this.db
      .prepare("DELETE FROM mailbox_snapshots WHERE account=?")
      .run(account);
  }
  saveMailboxSnapshot(account: string, messages: unknown[]) {
    this.db
      .prepare(
        "INSERT INTO mailbox_snapshots(account,messages,saved_at) VALUES(?,?,?) ON CONFLICT(account) DO UPDATE SET messages=excluded.messages,saved_at=excluded.saved_at",
      )
      .run(account, JSON.stringify(messages), Date.now());
  }
  secretIds(prefix: string): string[] {
    return (
      this.db
        .prepare("SELECT id FROM secrets WHERE substr(id,1,?)=?")
        .all(prefix.length, prefix) as { id: string }[]
    ).map((row) => row.id);
  }
  close() {
    this.db.close();
  }
}
