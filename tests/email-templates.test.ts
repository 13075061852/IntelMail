import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { applyCommand, emptyState } from "../shared/domain.js";
import {
  selectedTemplateReferences,
  templateDraftIssues,
  templateReferences,
  templateRules,
  type EmailTemplate,
} from "../shared/composer/email-templates.js";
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
test("explicit template content is kept and follow-ups cannot invent earlier contact", () => {
  const long = template("x".repeat(9000));
  assert.equal(selectedTemplateReferences([long])[0].body, long.body);
  const rules = templateRules({
    name: "第二封跟进开发信",
    subject: "跟进合作",
    body: "保持原结构。",
  });
  const draft = {
    subject: "Checking in on supplies",
    body: "I wanted to follow up on the note I sent about a month ago.",
  };
  assert.match(
    templateDraftIssues(rules, draft, [], "English").join(" "),
    /缺少已确认/,
  );
  assert.match(
    templateDraftIssues(
      rules,
      draft,
      [new Date().toISOString()],
      "English",
    ).join(" "),
    /一[个個]月前/,
  );
  assert.deepEqual(
    templateDraftIssues(
      rules,
      {
        ...draft,
        body: "Are you currently considering new suppliers for outdoor equipment?",
      },
      [],
      "English",
    ),
    [],
  );
});
