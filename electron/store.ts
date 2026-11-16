import { DatabaseSync } from "node:sqlite";
import { generationConcurrency } from "../shared/generation-progress.js";
import electron from "electron";
const safeStorage = electron.safeStorage;
import { mkdirSync, writeFileSync } from "node:fs";
import { exportBusiness } from "../shared/backup.js";
import { join } from "node:path";
import {
  defaultCompany,
  emptyState,
  log,
  type AppState,
} from "../shared/domain.js";
import { retireGoogleApi, retiredGoogleSecrets } from "./mail-migration.js";
export class Store {
  private db: DatabaseSync;
  private cached?: AppState;
  private serialized = new Map<string, string>();
  private entitiesReady = false;
  constructor(
    private directory: string,
    private changed: () => void,
  ) {
    this.db = new DatabaseSync(join(directory, "intelmail.sqlite"));
    if (
      Number(
        (
          this.db.prepare("PRAGMA user_version").get() as {
            user_version: number;
          }
        ).user_version,
      ) > 1
    ) {
      this.db.close();
      throw new Error("数据库版本高于当前程序，请使用更新版本打开");
    }
    this.db.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS secrets (id TEXT PRIMARY KEY, value BLOB NOT NULL); CREATE TABLE IF NOT EXISTS mail_bodies (account TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, saved_at INTEGER NOT NULL, PRIMARY KEY(account,id)); CREATE TABLE IF NOT EXISTS mailbox_snapshots (account TEXT PRIMARY KEY, messages TEXT NOT NULL, saved_at INTEGER NOT NULL);", 
    );
    if (
      !this.db.prepare("SELECT id FROM state WHERE id=1").get() &&
      Number(
        (
          this.db.prepare("PRAGMA user_version").get() as {
            user_version: number;
          }
        ).user_version,
      ) === 0
    )
      this.save(emptyState());
    const version = Number(
      (this.db.prepare("PRAGMA user_version").get() as { user_version: number })
        .user_version,
    );
    if (version > 1)
      throw new Error("数据库版本高于当前程序，请使用更新版本打开");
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
        this.writeEntities(previous);
        this.db.exec("PRAGMA user_version=1; DELETE FROM state; COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    } else {
      this.entitiesReady = true;
      this.cached = undefined;
      for (const row of this.db
        .prepare("SELECT kind,id,value FROM entities")
        .all() as { kind: string; id: string; value: string }[])
        this.serialized.set(`${row.kind}:${row.id}`, row.value);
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
        for (const draft of s.mailDrafts || []) {
          if (draft.status === "sending") {
            draft.status = "uncertain";
            draft.approvedVersion = undefined;
            draft.error =
              "上次退出时正在提交，请核查 Gmail 已发送记录，勿直接重发。";
            log(s, "手动邮件待核查", draft.id);
          }
        }
        for (const record of s.sendRecords ?? [])
          if (record.status === "sending") record.status = "uncertain";
        for (const c of s.customers) {
          // Older workspaces used a manual "待重写" state. Rewrites now start
          // immediately, so surface them in the research queue on upgrade.
          if (c.status === "rejected") c.status = "new";
          if (c.status === "sending") {
            c.status = "uncertain";
            c.error =
              "上次退出时正在提交邮件，请核查已发送文件夹，勿直接重试。";
            log(s, "待核查", c.error, c.id);
          }
        }
        // Importing real customers used to leave the demo flag on, which silently
        // blocked model calls and sending. Such a workspace is no longer a demo.
        if (s.demo && !s.customers.some((c) => c.id.startsWith("demo-"))) {
          s.demo = false;
          log(s, "退出示例工作区", "工作区已保存真实客户，自动退出示例空间");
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
    if (!this.cached) {
      if (!this.entitiesReady)
        this.cached = JSON.parse(
          (
            this.db.prepare("SELECT value FROM state WHERE id=1").get() as {
              value: string;
            }
          ).value,
        );
      else {
        const meta = JSON.parse(
          (
            this.db
              .prepare("SELECT value FROM workspace_meta WHERE id=1")
              .get() as { value: string }
          ).value,
        );
        for (const kind of [
          "customers",
          "audit",
          "mailDrafts",
          "sendRecords",
          "customerReplies",
          "contactRules",
        ]) {
          const rows = this.db
            .prepare("SELECT value FROM entities WHERE kind=? ORDER BY rowid")
            .all(kind) as { value: string }[];
          const values = new Map(
            rows.map((r) => {
              const item = JSON.parse(r.value);
              return [item.key, item.value];
            }),
          );
          meta[kind] = (meta.entityOrder?.[kind] ?? [])
            .map((id: string) => values.get(id))
            .filter(Boolean);
        }
        delete meta.entityOrder;
        this.cached = meta;
      }
    }
    return structuredClone(this.cached!);
  }
  private writeEntities(state: AppState) {
    const meta = { ...state } as Record<string, unknown>;
    const order: Record<string, string[]> = {};
    const keep = new Set<string>();
    const nextSerialized = new Map<string, string>();
    const upsert = this.db.prepare(
      "INSERT INTO entities(kind,id,value) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value",
    );
    for (const kind of [
      "customers",
      "audit",
      "mailDrafts",
      "sendRecords",
      "customerReplies",
      "contactRules",
    ] as const) {
      order[kind] = [];
      const list = state[kind] ?? [];
      list.forEach((item, index) => {
        const row = item as unknown as Record<string, unknown>;
        const id = String(
          row.id ??
            (kind === "contactRules"
              ? row.email
              : kind === "customerReplies"
                ? `${row.account}:${(row.message as { id: string }).id}`
                : index),
        );
        order[kind].push(id);
        const key = `${kind}:${id}`,
          value = JSON.stringify({ key: id, value: item });
        keep.add(key);
        nextSerialized.set(key, value);
        if (this.serialized.get(key) !== value) upsert.run(kind, id, value);
      });
      delete meta[kind];
    }
    for (const key of this.serialized.keys())
      if (!keep.has(key)) {
        const colon = key.indexOf(":");
        this.db
          .prepare("DELETE FROM entities WHERE kind=? AND id=?")
          .run(key.slice(0, colon), key.slice(colon + 1));
      }
    meta.entityOrder = order;
    this.db
      .prepare(
        "INSERT INTO workspace_meta(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
      )
      .run(JSON.stringify(meta));
    return nextSerialized;
  }
  save(state: AppState) {
    if (!this.entitiesReady)
      this.db
        .prepare(
          "INSERT INTO state(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
        )
        .run(JSON.stringify(state));
    else {
      const ownTransaction = !this.db.isTransaction;
      if (ownTransaction) this.db.exec("BEGIN IMMEDIATE");
      let nextSerialized: Map<string, string>;
      try {
        nextSerialized = this.writeEntities(state);
        if (ownTransaction) this.db.exec("COMMIT");
      } catch (error) {
        if (ownTransaction) this.db.exec("ROLLBACK");
        throw error;
      }
      this.serialized = nextSerialized!;
    }
    this.cached = structuredClone(state);
    this.changed();
  }
  backup() {
    const path = join(
      this.directory,
      "backups",
      `workspace-${Date.now()}.json`,
    );
    mkdirSync(join(this.directory, "backups"), { recursive: true });
    writeFileSync(path, JSON.stringify(exportBusiness(this.get())), "utf8");
    return path;
  }
  mutate(fn: (state: AppState) => void) {
    const s = this.get();
    fn(s);
    this.save(s);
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
