import { customerRevision } from "../shared/customers/review.js";
import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { Store } from "../electron/store.ts";
import { emptyState, applyCommand } from "../shared/domain.ts";
import { StateFeed, mergeState } from "../shared/state-delta.ts";
import { packStateDelta } from "../shared/state-cards.ts";
import { businessCardImage } from "../shared/mail/business-card.ts";

function timed(work: () => void) {
  const start = performance.now();
  work();
  return performance.now() - start;
}
function median(values: number[]) {
  return +values
    .sort((a, b) => a - b)
    [Math.floor(values.length / 2)].toFixed(3);
}
const contacts = (count: number, email: boolean) =>
  Array.from({ length: count }, (_, index) => {
    const address = email ? "client" + index + "@example.com" : "";
    const name = "Client " + index;
    return {
      email: address,
      name,
      website: "",
      contact: "",
      country: "",
      industry: "",
      sourceRows: [{ Company: name, Email: address }],
    };
  });
function measureImport(count: number, withMail: boolean) {
  const customers = contacts(count, withMail);
  const run = () =>
    timed(() => {
      assert.equal(
        applyCommand(emptyState(), { type: "import", customers }).customers
          .length,
        count,
      );
    });
  run();
  return { count, withMail, medianMs: median(Array.from({ length: 5 }, run)) };
}
function measureSync(count: number) {
  const customers = contacts(count, true);
  const original = applyCommand(emptyState(), { type: "import", customers });
  const samples = [
    {
      mode: "append",
      rows: [{ ...customers[0], email: "new-customer@example.com" }],
    },
    { mode: "unchanged", rows: customers },
    {
      mode: "evidence",
      rows: customers.map((row) => ({
        ...row,
        sourceRows: [{ ...row.sourceRows[0], Note: "New" }],
      })),
    },
  ];
  return samples.map(({ mode, rows }) => {
    const run = () =>
      timed(() => {
        const next = applyCommand(original, {
          type: "import",
          customers: rows,
        });
        assert.equal(
          next.customers.length,
          count + (mode === "append" ? 1 : 0),
        );
        if (mode === "unchanged")
          assert.equal(next.customers, original.customers);
        if (mode === "evidence")
          assert.equal(next.customers.at(-1)?.sourceRows?.length, 2);
        assert.equal(original.customers.at(-1)?.sourceRows?.length, 1);
      });
    run();
    return { count, mode, medianMs: median(Array.from({ length: 5 }, run)) };
  });
}
function measureEdit(count: number) {
  const temp = mkdtempDisposableSync(join(tmpdir(), "intelmail-benchmark-"));
  const store = new Store(temp.path, () => {});
  try {
    store.save(
      applyCommand(emptyState(), {
        type: "import",
        customers: contacts(count, true),
      }),
    );
    const feed = new StateFeed();
    let patch = packStateDelta(feed.read(store.snapshot(), 0)),
      view = mergeState(undefined, patch);
    const metrics = [];
    for (const mode of ["row", "customer-edit"]) {
      const writes: number[] = [],
        deltas: number[] = [],
        sizes: number[] = [],
        merges: number[] = [];
      for (let i = 0; i < 9; i++) {
        const index = mode === "row" ? 0 : count - 1;
        const name = mode + " edit " + i;
        writes.push(
          timed(() => {
            if (mode === "row")
              store.mutate((s) => {
                s.customers[index].name = name;
              });
            else {
              const state = store.snapshot(),
                c = state.customers[index];
              store.save(
                applyCommand(state, {
                  type: "customer-edit",
                  expected: customerRevision(c),
                  id: c.id,
                  customer: { ...c, name },
                }),
              );
            }
          }),
        );
        deltas.push(
          timed(() => {
            patch = packStateDelta(feed.read(store.snapshot(), patch.version));
            sizes.push(Buffer.byteLength(JSON.stringify(patch)));
          }),
        );
        merges.push(
          timed(() => {
            view = mergeState(view, structuredClone(patch));
          }),
        );
        assert.equal(view.customers[index].name, name);
        assert.equal(patch.lists?.customers?.order, undefined);
      }
      assert.deepStrictEqual(view, store.snapshot());
      metrics.push({
        count,
        mode,
        writeMs: median(writes.slice(2)),
        deltaMs: median(deltas.slice(2)),
        patchBytes: median(sizes.slice(2)),
        mergeMs: median(merges.slice(2)),
      });
    }
    return metrics;
  } finally {
    store.close();
    temp.remove();
  }
}
function measureCardTransfer(count: number) {
  const state = applyCommand(emptyState(), {
    type: "import",
    customers: contacts(count, true),
  });
  state.company.cardImage = businessCardImage(state.company);
  state.sendRecords = state.customers.map((c, index) => {
    const message = {
      subject: "Catalog",
      body: "Details",
      version: 1,
      company: state.company,
      createdAt: "2026-01-02T03:04:05.000Z",
    };
    c.drafts = [
      {
        ...message,
        approvedCompany: state.company,
        approvedVersion: 1,
        approvedRecipient: c.email,
      },
    ];
    return {
      id: "send-" + index,
      customerId: c.id,
      company: state.company,
      from: "sales@example.com",
      to: c.email,
      version: 1,
      subject: message.subject,
      body: message.body,
      status: "sent",
      submittedAt: message.createdAt,
    };
  });
  const raw = new StateFeed().read(state, 0);
  const packed = packStateDelta(raw);
  assert.equal(packed.images?.length, 1);
  assert.deepStrictEqual(mergeState(undefined, structuredClone(packed)), state);
  const rawBytes = Buffer.byteLength(JSON.stringify(raw));
  const packedBytes = Buffer.byteLength(JSON.stringify(packed));
  return {
    count,
    rawBytes,
    packedBytes,
    reductionPercent: +(100 * (1 - packedBytes / rawBytes)).toFixed(2),
  };
}
function measureCancellation(count: number) {
  const state = applyCommand(emptyState(), {
    type: "import",
    customers: contacts(count, true),
  });
  const ids = state.customers.map((c) => {
    c.status = "queued";
    return c.id;
  });
  const run = () =>
    timed(() => {
      const result = applyCommand(state, { type: "cancel", ids });
      assert.equal(result.audit.length, state.audit.length + count);
      assert.equal(result.audit[0].customerId, ids.at(-1));
    });
  run();
  return { count, medianMs: median(Array.from({ length: 5 }, run)) };
}
const imports = [500, 1000, 2000, 4000].flatMap((count) =>
  [true, false].map((withMail) => measureImport(count, withMail)),
);
const edits = [1000, 10000, 25000].flatMap(measureEdit);
const cancellations = [100, 1000, 5000, 25000].map(measureCancellation);
console.log(
  JSON.stringify(
    {
      runtime: process.version,
      imports,
      edits,
      cancellations,
      sync: measureSync(25000),
      cardTransfer: measureCardTransfer(100),
    },
    null,
    2,
  ),
);
