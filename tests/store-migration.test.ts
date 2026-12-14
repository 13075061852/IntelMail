import { customerRevision } from "../shared/customers/review.js";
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

test("restart keeps a bound queue paused and sends incomplete legacy approvals back for review only once", () => {
  const path = mkdtempSync(join(tmpdir(), "intelmail-review-"));
  let store: Store | undefined;
  try {
    const state = applyCommand(emptyState(), {
      type: "import",
      customers: ["legacy", "bound"].map((name) => ({
        name,
        email: name + "@example.com",
        website: "",
        country: "",
        contact: "",
        industry: "",
      })),
    });
    state.queuePaused = false;
    for (const customer of state.customers) {
      customer.status = "queued";
      customer.senderAccount = "sales@example.com";
      customer.senderAccountId = "smtp:sales";
      customer.drafts = [
        {
          createdAt: new Date().toISOString(),
          version: 1,
          approvedVersion: 1,
          subject: "offer",
          body: "Hello",
          approvedCompany: state.company,
          approvedRecipient: customer.email,
          ...(customer.name === "bound"
            ? { approvedSenderId: customer.senderAccountId }
            : {}),
        },
      ];
    }
    store = new Store(path, () => {});
    store.save(state);
    for (let restart = 0; restart < 2; restart++) {
      store.close();
      store = new Store(path, () => {});
      const result = store.get();
      const [legacy, bound] = result.customers;
      assert.equal(result.queuePaused, true);
      assert.equal(legacy.status, "review");
      assert.match(legacy.error ?? "", /重新审批/);
      assert.equal(legacy.drafts[0].approvedVersion, undefined);
      assert.equal(bound.status, "queued");
      assert.equal(bound.drafts[0].approvedVersion, 1);
      assert.equal(
        result.audit.filter((entry) => entry.action === "需要重新审批").length,
        1,
      );
    }
  } finally {
    store?.close();
    rmSync(path, { recursive: true, force: true });
  }
});

test("startup refuses missing entities rather than silently removing them from the next snapshot", () => {
  const path = mkdtempSync(join(tmpdir(), "intelmail-incomplete-"));
  try {
    const store = new Store(path, () => {});
    store.save(
      applyCommand(emptyState(), {
        type: "import",
        customers: [
          {
            name: "Test",
            email: "example@example.com",
            country: "",
            website: "",
            industry: "",
            contact: "",
          },
        ],
      }),
    );
    store.close();
    const file = join(path, "intelmail.sqlite");
    const db = new DatabaseSync(file);
    db.exec("DELETE FROM entities WHERE kind='customers'");
    const before = db.prepare("SELECT value FROM workspace_meta").get()!.value;
    db.close();
    assert.throws(() => new Store(path, () => {}), /工作区记录不完整/);
    const verify = new DatabaseSync(file);
    try {
      assert.equal(
        verify.prepare("SELECT value FROM workspace_meta").get()!.value,
        before,
      );
    } finally {
      verify.close();
    }
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

test("a rejected write rolls back earlier entity changes without publishing a partial snapshot", () => {
  const path = mkdtempSync(join(tmpdir(), "intelmail-rollback-"));
  try {
    const store = new Store(path, () => {});
    const base = applyCommand(emptyState(), {
      type: "import",
      customers: ["1", "2"].map((value) => ({
        name: value,
        email: value + "@example.com",
        contact: "",
        country: "",
        website: "",
        industry: "",
      })),
    });
    store.save(base);
    const before = store.snapshot();
    const verifier = new DatabaseSync(join(path, "intelmail.sqlite"));
    try {
      verifier.exec(
        "CREATE TRIGGER failAudit BEFORE INSERT ON entities WHEN NEW.kind='audit' BEGIN SELECT RAISE(ABORT,'test rollback'); END",
      );
      assert.throws(
        () =>
          store.save(
            applyCommand(before, {
              type: "customer-edit",
              expected: customerRevision(before.customers[0]),
              id: before.customers[0].id,
              customer: { ...before.customers[0], name: "attempted" },
            }),
          ),
        /test rollback/,
      );
      assert.strictEqual(store.snapshot(), before);
      const read = verifier.prepare(
        "SELECT json_extract(value,'$.value.name') AS name FROM entities WHERE kind='customers' AND id=?",
      );
      assert.equal(read.get(before.customers[0].id)?.name, "1");
      verifier.exec("DROP TRIGGER failAudit");
      store.mutate((s) => {
        s.customers[0].name = "updated";
      });
      assert.equal(store.snapshot().customers[0].name, "updated");
      assert.equal(read.get(before.customers[0].id)?.name, "updated");
      assert.equal(before.customers[0].name, "1");
      assert.equal(store.snapshot().customers[1], before.customers[1]);
      const bad = store.get();
      bad.customers.push(bad.customers[0]);
      assert.throws(() => store.save(bad), /重复/);
    } finally {
      verifier.close();
      store.close();
    }
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

test("settings saves retain published customer records and unchanged reads reuse state", () => {
  const path = mkdtempSync(join(tmpdir(), "intelmail-settings-"));
  try {
    const store = new Store(path, () => {});
    try {
      store.save(
        applyCommand(store.get(), {
          type: "import",
          customers: [
            {
              name: "Persistent",
              email: "persist@example.com",
              website: "",
              country: "",
              contact: "",
              industry: "",
            },
          ],
        }),
      );
      const before = store.snapshot();
      const feed = new StateFeed();
      const initial = feed.read(before, 0);
      assert.equal(
        mergeState(before, feed.read(before, initial.version)),
        before,
      );
      store.saveSettings({ ...store.settings(), intervalSeconds: 90 }, false);
      assert.equal(store.snapshot().customers, before.customers);
      const patch = feed.read(store.snapshot(), initial.version);
      assert.equal(patch.fields?.settings?.intervalSeconds, 90);
      assert.equal(patch.lists?.customers, undefined);
      store.mutate((state) => {
        state.settings.dailyLimit = 15;
      });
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
