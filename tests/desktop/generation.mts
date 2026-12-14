import { customerRevision } from "../../shared/customers/review.js";
import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { applyCommand, emptyState } from "../../shared/domain.ts";
import {
  button,
  capture,
  state as snapshot,
  type Scenario,
} from "./fixture.mts";
import { pausedSenders } from "./approval.mts";

type TestBridge = {
  imReview: {
    result: {
      researchCalls: number;
      pending: boolean;
      sends: number;
      input: {
        currentWebsite: string;
        priorMention: boolean;
        notesIncluded: boolean;
        priorWebsite?: string;
        priorResearch?: string;
      };
    };
    done: () => void;
  };
};
export const generation: Scenario = async (desktop) => {
  const original = {
    name: "Original prospect",
    email: "old@example.com",
    website: "https://old.example.com",
    contact: "",
    country: "",
    industry: "",
    sourceRows: [{ InternalNote: "fixture-only" }],
  };
  let state = applyCommand(emptyState(), {
    type: "import",
    customers: [original],
  });
  const customer = state.customers[0];
  const now = new Date().toISOString();
  Object.assign(customer, {
    status: "review",
    research: "Original prospect research",
    sources: [
      {
        url: original.website,
        title: "Old company",
        excerpt: "Old research",
        fetchedAt: now,
      },
    ],
    drafts: [
      {
        version: 1,
        subject: "V1 before rewrite",
        body: "Hello V1",
        createdAt: now,
      },
    ],
  });
  state = applyCommand(state, {
    type: "customer-edit",
    expected: customerRevision(customer),
    id: customer.id,
    customer: {
      ...original,
      name: "New prospect",
      email: "new@example.com",
      website: "https://new.example.com",
    },
  });
  state.emailTemplates = [
    {
      id: crypto.randomUUID(),
      name: "Test template",
      enabled: true,
      subject: "Catalog",
      body: "Introduce our catalog.",
      updatedAt: now,
    },
  ];
  state.manualQueuePaused = state.queuePaused = true;

  desktop.seed(pausedSenders(state));
  const { app, page } = await desktop.open("generation");
  const read = () =>
    app.evaluate(() => (globalThis as unknown as TestBridge).imReview.result);
  const finish = () =>
    app.evaluate(() => (globalThis as unknown as TestBridge).imReview.done());
  await button(page, "审批中心").click();
  await page.locator("tr").filter({ hasText: "New prospect" }).first().click();
  await expect(page.locator(".mail-editor-meta")).toContainText("版本 1");
  await page
    .getByRole("checkbox", { name: "选择 New prospect", exact: true })
    .check();
  await button(page, "研究与写信").click();
  await page
    .getByRole("checkbox", { name: "选用模板：Test template", exact: true })
    .check();
  await expect(page.getByText(/额外表格列 0 项/)).toBeVisible();
  await button(page, "开始写信").click();
  try {
    await expect
      .poll(async () => (await read()).pending, { timeout: 15000 })
      .toBe(true);
    await expect(button(page, "批准 1")).toBeDisabled();
    await expect(button(page, "批准")).toBeDisabled();
    const service = await read();
    assert.equal(service.researchCalls, 1);
    assert.equal(service.input.currentWebsite, "https://new.example.com");
    assert.equal(service.input.priorWebsite, undefined);
    assert.equal(service.input.priorResearch, undefined);
    assert.equal(service.input.priorMention, false);
    assert.equal(service.input.notesIncluded, false);
    await capture(page, "generation-active");
  } finally {
    await finish();
  }
  await expect(page.locator(".mail-editor-meta")).toContainText("版本 2", {
    timeout: 15000,
  });
  const after = (await snapshot(page)).customers[0];
  assert.equal(after.status, "review");
  assert.equal(after.drafts.at(-1)?.approvedVersion, undefined);
  assert.equal(after.drafts.at(-1)?.origin?.kind, "ai");
  assert.match(after.research ?? "", /Verified facts/);
  await expect(button(page, "批准")).toBeEnabled();
  assert.equal((await read()).sends, 0);
};
