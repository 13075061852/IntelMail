import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../electron/store.js";
import { applyCommand, emptyState } from "../shared/domain.js";
import { mergeState, StateFeed } from "../shared/state-delta.js";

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

test("settings saves retain published customer records and unchanged reads reuse state", () => {
  const path = mkdtempSync(join(tmpdir(), "intelmail-settings-"));
  try {
    const store = new Store(path, () => {});
    try {
      store.save(applyCommand(store.get(), {
        type: "import",
        customers: [{
          name: "Persistent", email: "persist@example.com", website: "",
          country: "", contact: "", industry: "",
        }],
      }));
      const before = store.snapshot();
      const feed = new StateFeed();
      const initial = feed.read(before, 0);
      assert.equal(mergeState(before, feed.read(before, initial.version)), before);
      store.saveSettings({ ...store.settings(), intervalSeconds: 90 }, false);
      assert.equal(store.snapshot().customers, before.customers);
      const patch = feed.read(store.snapshot(), initial.version);
      assert.equal(patch.fields?.settings?.intervalSeconds, 90);
      assert.equal(patch.lists?.customers, undefined);
      store.mutate((state) => { state.settings.dailyLimit = 15; });
      assert.equal(store.snapshot().customers, before.customers);
    } finally {
      store.close();
    }
    const reopened = new Store(path, () => {});
    try {
      assert.equal(reopened.settings().intervalSeconds, 90);
      assert.equal(reopened.settings().dailyLimit, 15);
      assert.equal(reopened.get().customers[0].name, "Persistent");
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});
