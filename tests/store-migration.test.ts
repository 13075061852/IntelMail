import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../electron/store.js";
import { applyCommand, emptyState } from "../shared/domain.js";

test("legacy JSON database migrates transactionally and survives two reopen cycles", () => {
  const path = mkdtempSync(join(tmpdir(), "intelmail-migrate-"));
  try {
    const initial = applyCommand(emptyState(), {
      type: "import",
      customers: [
        {
          name: "Legacy",
          email: "legacy@example.com",
          website: "",
          country: "",
          contact: "",
          industry: "",
        },
      ],
    });
    const db = new DatabaseSync(join(path, "intelmail.sqlite"));
    db.exec("CREATE TABLE state(id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
    db.prepare("INSERT INTO state VALUES(1,?)").run(JSON.stringify(initial));
    db.close();
    let store = new Store(path, () => {});
    assert.equal(store.get().customers[0].name, "Legacy");
    assert.equal(readdirSync(join(path, "backups")).length, 1);
    store.mutate((s) => {
      s.customers[0].name = "Updated";
    });
    store.close();
    store = new Store(path, () => {});
    assert.equal(store.get().customers[0].name, "Updated");
    store.mutate((s) => {
      s.customers = [];
    });
    store.close();
    store = new Store(path, () => {});
    assert.equal(store.get().customers.length, 0);
    store.close();
    const verify = new DatabaseSync(join(path, "intelmail.sqlite"));
    assert.equal(
      (verify.prepare("PRAGMA user_version").get() as { user_version: number })
        .user_version,
      1,
    );
    verify.close();
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});
