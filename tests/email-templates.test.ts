import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { applyCommand, emptyState } from "../shared/domain.js";
import {
  templateReferences,
  type EmailTemplate,
} from "../shared/email-templates.js";
import { commandSchema } from "../shared/validation.js";
import { exportBusiness, restoreBusiness } from "../shared/backup.js";

const template = (body = "An outdoor introduction"): EmailTemplate => ({
  id: randomUUID(),
  name: "Outdoor",
  subject: "Hello",
  body,
  enabled: true,
  updatedAt: new Date().toISOString(),
});

test("templates persist through edits and backup restoration without changing customer drafts", () => {
  const first = template();
  const state = applyCommand(
    emptyState(),
    commandSchema.parse({ type: "template-save", template: first }),
  );
  const updated = applyCommand(state, {
    type: "template-save",
    template: { ...first, body: "Revised", enabled: false },
  });
  assert.equal(updated.emailTemplates?.length, 1);
  assert.equal(state.emailTemplates?.[0].body, first.body);
  const restored = restoreBusiness(emptyState(), exportBusiness(updated));
  assert.equal(restored.emailTemplates?.[0].body, "Revised");
  assert.equal(restored.emailTemplates?.[0].enabled, false);
  assert.deepEqual(
    applyCommand(restored, { type: "template-delete", id: first.id })
      .emailTemplates,
    [],
  );
});

test("template references exclude disabled examples and rank relevant examples within prompt budget", () => {
  const rows = Array.from({ length: 8 }, () => template("x".repeat(9000)));
  rows.push({ ...template("Camping backpack retailers"), name: "Relevant" });
  rows.unshift({
    ...template("Camping backpack retailers"),
    enabled: false,
    name: "Disabled",
  });
  const refs = templateReferences(rows, "Camping backpack");
  assert.equal(refs.length, 5);
  assert.equal(refs[0].name, "Relevant");
  assert.ok(refs.every((t) => t.name !== "Disabled" && t.body.length <= 6000));
  assert.deepEqual(templateReferences(), []);
});

test("template validation rejects empty content and oversized examples", () => {
  for (const body of ["  ", "x".repeat(20001)]) {
    assert.equal(
      commandSchema.safeParse({
        type: "template-save",
        template: template(body),
      }).success,
      false,
    );
  }
});
