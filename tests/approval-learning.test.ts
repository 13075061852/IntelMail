import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyState, type Customer } from "../shared/domain.js";
import {
  learningExample,
  relevantLessons,
} from "../shared/composer/approval-learning.js";
const customer = (): Customer => ({
  id: "c",
  name: "Customer",
  email: "",
  website: "",
  country: "US",
  industry: "Outdoor",
  contact: "",
  blocked: false,
  sources: [],
  status: "approved",
  drafts: [
    {
      version: 1,
      subject: "Before",
      body: "Before",
      feedback: "不要夸大效果",
      createdAt: "",
    },
    {
      version: 2,
      approvedVersion: 2,
      subject: "After",
      body: "After",
      createdAt: "",
    },
  ],
});
test("learn only a revised, approved non-demo draft", () => {
  const state = emptyState();
  const c = customer();
  assert.ok(learningExample(state, c));
  c.drafts[1].approvedVersion = undefined;
  assert.equal(learningExample(state, c), undefined);
  c.drafts.pop();
  c.drafts[0].approvedVersion = 1;
  assert.equal(learningExample(state, c), undefined);
  state.demo = true;
  assert.equal(learningExample(state, customer()), undefined);
});
test("lessons are deduplicated and scoped by company, language and context", () => {
  const state = emptyState();
  const c = customer();
  state.approvalLessons = [
    {
      key: "c:2",
      company: state.company.name,
      industry: "Outdoor",
      country: "US",
      language: state.company.language,
      summary: "不夸大效果",
      createdAt: "",
    },
  ];
  assert.equal(learningExample(state, c), undefined);
  assert.deepEqual(relevantLessons(state, c), ["不夸大效果"]);
  c.country = "France";
  c.industry = "Software";
  assert.deepEqual(relevantLessons(state, c), []);
  state.company.name = "Other";
  assert.deepEqual(relevantLessons(state, customer()), []);
});
