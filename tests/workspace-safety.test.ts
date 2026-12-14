import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  applyCommand,
  emptyState,
  type CustomerInput,
} from "../shared/domain.js";
import {
  exportBusiness,
  parseBusiness,
  restoreBusiness,
} from "../shared/backup.js";
import { businessCardImage } from "../shared/mail/business-card.js";
import { importCounts } from "../shared/customers/import.js";
import { Store } from "../electron/store.js";
import {
  readBackupFile,
  writeBackupFile,
} from "../electron/workspace/backup-files.js";

const row = (i: number): CustomerInput => ({
  email: "customer" + i + "@example.com",
  name: "Company " + i,
  website: "",
  industry: "",
  country: "",
  contact: "",
});
const fixture = (count = 1) =>
  applyCommand(emptyState(), {
    type: "import",
    customers: Array.from({ length: count }, (_, i) => row(i)),
  });

test("preview, exit and import preserve the actual customer suppression list, profiles, drafts and audit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "intelmail-demo-"));
  let store: Store | undefined;
  try {
    store = new Store(dir, () => {});
    const real = applyCommand(emptyState(), {
      type: "contact-rule",
      email: row(0).email,
      reason: "unsubscribe",
      note: "Keep",
    });
    real.company.name = "My company";
    real.settings.dailyLimit = 8;
    real.emailTemplates = [
      {
        id: crypto.randomUUID(),
        name: "Keep",
        body: "Body",
        subject: "Title",
        enabled: true,
        updatedAt: new Date().toISOString(),
      },
    ];
    real.mailDrafts = [
      {
        id: "mine",
        status: "draft",
        account: "owner@example.com",
        version: 1,
        subject: "Note",
        body: "Text",
        to: "",
        createdAt: "",
        updatedAt: "",
      },
    ];
    store.save(real);
    const samples = applyCommand(real, { type: "demo" });
    assert.deepEqual(applyCommand(samples, { type: "clearDemo" }), real);
    assert.equal(
      applyCommand(samples, { type: "import", customers: [row(0)] })
        .customers[0].blocked,
      true,
    );
    store.save(samples);
    assert.equal(store.snapshot().demo, true);
    store.mutate((s) => {
      s.customers[0].name = "Temporary";
      s.audit = [];
    });
    assert.equal(store.businessSnapshot().company.name, "My company");
    assert.equal(store.businessSnapshot().audit.length, 1);
    store.close();
    store = new Store(dir, () => {});
    assert.equal(store.snapshot().demo, false);
    assert.equal(store.snapshot().customers.length, 0);
    assert.equal(store.snapshot().settings.dailyLimit, 8);
    assert.equal(store.snapshot().emailTemplates?.[0].name, "Keep");
    assert.equal(store.snapshot().mailDrafts?.[0].id, "mine");
    assert.equal(store.snapshot().contactRules?.[0].reason, "unsubscribe");
  } finally {
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("previews and persisted imports use the same deduplication even for reordered extra columns", () => {
  const inputs = [
    { ...row(1), email: "", sourceRows: [{ A: "y", B: "x" }] },
    { ...row(2), email: "", sourceRows: [{ B: "x", A: "y" }] },
    { ...row(3), email: "" },
    { ...row(4), email: "" },
    row(5),
    { ...row(5), email: "CUSTOMER5@example.com" },
  ];
  assert.deepEqual(importCounts(inputs, []), { duplicates: 2, added: 4 });
  const first = applyCommand(emptyState(), {
    type: "import",
    customers: inputs,
  });
  assert.equal(first.customers.length, 4);
  const more = applyCommand(first, { type: "import", customers: inputs });
  assert.equal(
    more.customers.length - first.customers.length,
    importCounts(inputs, first.customers).added,
  );
});

test("backups deduplicate artwork without editing arbitrary source cells, restore legacy data, and preserve opt-outs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "intelmail-cards-"));
  try {
    const file = join(dir, "business.json");
    const state = fixture(100);
    const image = businessCardImage(state.company);
    state.company.cardImage = image;
    state.sendRecords = state.customers.map((c, i) => {
      c.sourceRows = [{ cardImage: "image:0" }];
      c.drafts = [
        {
          subject: "Subject",
          body: "Content",
          version: 1,
          createdAt: "",
          approvedVersion: 1,
          approvedCompany: state.company,
          company: state.company,
        },
      ];
      c.status = "sending";
      return {
        id: "s" + i,
        customerId: c.id,
        company: state.company,
        body: "Content",
        subject: "Subject",
        from: "sender@example.com",
        to: c.email,
        version: 1,
        status: "sending",
        submittedAt: "",
      };
    });
    await writeBackupFile(file, state);
    const raw = await readFile(file, "utf8");
    assert.ok(Buffer.byteLength(raw) < 1_000_000);
    const compact = JSON.parse(raw);
    assert.equal(compact.images.length, 1);
    assert.throws(() => parseBusiness({ ...compact, images: [] }), /图片缺失/);
    const current = applyCommand(emptyState(), {
      type: "contact-rule",
      email: row(0).email,
      reason: "unsubscribe",
      note: "Keep",
    });
    current.settings.customerImportPath = "local.xlsx";
    current.settings.customerImportPaused = false;
    const restored = restoreBusiness(current, await readBackupFile(file));
    assert.equal(restored.settings.customerImportPath, "local.xlsx");
    assert.equal(restored.settings.customerImportPaused, true);
    assert.equal(current.settings.customerImportPaused, false);
    assert.equal(restored.customers[0].sourceRows?.[0].cardImage, "image:0");
    assert.ok(restored.customers[0].blocked);
    assert.equal(restored.customers[0].drafts[0].company?.cardImage, image);
    assert.equal(restored.sendRecords?.at(-1)?.company?.cardImage, image);
    assert.equal(restored.customers[0].status, "uncertain");
    assert.equal(restored.sendRecords?.[0].status, "uncertain");
    assert.ok(restored.manualQueuePaused);
    assert.equal(restored.customers[0].drafts[0].approvedVersion, undefined);
    assert.equal(state.customers[0].drafts[0].approvedVersion, 1);
    const legacy = exportBusiness(fixture());
    const plain = {
      ...legacy,
      version: 1,
      data: { ...legacy.data, company: state.company },
    };
    assert.equal(restoreBusiness(emptyState(), plain).company.cardImage, image);
    await writeFile(file, "previous");
    state.company.cardImage = "bad-card";
    await assert.rejects(writeBackupFile(file, state), /备份/);
    assert.equal(await readFile(file, "utf8"), "previous");
    const invalid = exportBusiness(fixture());
    invalid.data.customers[0].id = "demo-0";
    assert.throws(() => parseBusiness(invalid), /示例/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a valid export with over 100,000 customers can be parsed by the same build", () => {
  const backup = exportBusiness(fixture(100001));
  assert.equal(parseBusiness(backup).data.customers.length, 100001);
});
