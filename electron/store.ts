import { DatabaseSync } from "node:sqlite";
import { generationConcurrency } from "../shared/generation-progress.js";
import { safeStorage } from "electron";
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
  constructor(
    directory: string,
    private changed: () => void,
  ) {
    this.db = new DatabaseSync(join(directory, "intelmail.sqlite"));
    this.db.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS secrets (id TEXT PRIMARY KEY, value BLOB NOT NULL); CREATE TABLE IF NOT EXISTS mail_bodies (account TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, saved_at INTEGER NOT NULL, PRIMARY KEY(account,id));",
    );
    if (!this.db.prepare("SELECT id FROM state WHERE id=1").get())
      this.save(emptyState());
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.mutate((s) => {
        retireGoogleApi(s);
        s.settings.generationConcurrency = generationConcurrency(
          s.settings.generationConcurrency,
        );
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
        for (const c of s.customers)
          if (c.status === "sending") {
            c.status = "uncertain";
            c.error =
              "上次退出时正在提交邮件，请核查已发送文件夹，勿直接重试。";
            log(s, "待核查", c.error, c.id);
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
    return JSON.parse(
      (
        this.db.prepare("SELECT value FROM state WHERE id=1").get() as {
          value: string;
        }
      ).value,
    );
  }
  save(state: AppState) {
    this.db
      .prepare(
        "INSERT INTO state(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
      )
      .run(JSON.stringify(state));
    this.changed();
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
    this.db.exec("DELETE FROM mail_bodies");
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
