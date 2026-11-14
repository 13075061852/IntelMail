import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyState, type AppState } from "../shared/domain.js";
import {
  countdownText,
  dailyProgress,
  intervalProgress,
  remainingSeconds,
  submittedToday,
  type MailQueueStatus,
} from "../shared/mail-queue.js";

function stateWithAudit(entries: [string, Date][]): AppState {
  const state = emptyState();
  state.audit = entries.map(([action, at]) => ({
    id: crypto.randomUUID(),
    at: at.toISOString(),
    action,
    detail: "",
  }));
  return state;
}

const status = (over: Partial<MailQueueStatus> = {}): MailQueueStatus => ({
  nextAt: 0,
  intervalSeconds: 60,
  dailySent: 0,
  dailyLimit: 100,
  queued: 0,
  paused: true,
  sending: false,
  ...over,
});

test("daily quota counts only today's submitted mails", () => {
  const now = new Date(2026, 10, 13, 15, 0, 0);
  const state = stateWithAudit([
    ["提交发送", new Date(2026, 10, 13, 0, 5, 0)],
    ["提交发送", new Date(2026, 10, 13, 14, 59, 0)],
    ["已发送", new Date(2026, 10, 13, 14, 0, 0)],
    ["提交发送", new Date(2026, 10, 12, 23, 59, 0)],
  ]);
  assert.equal(submittedToday(state, now), 2);
});

test("countdown rounds up so the last second is never skipped", () => {
  const now = 1_000_000;
  const queue = status({ nextAt: now + 14_400 });
  assert.equal(remainingSeconds(queue, now), 15);
  assert.equal(remainingSeconds(queue, now + 15_000), 0);
  assert.equal(remainingSeconds(status(), now), 0);
  assert.equal(countdownText(0), "00:00");
  assert.equal(countdownText(9), "00:09");
  assert.equal(countdownText(75), "01:15");
  assert.equal(countdownText(-4), "00:00");
});

test("daily and interval progress stay inside 0..1", () => {
  assert.equal(dailyProgress(status({ dailySent: 25, dailyLimit: 100 })), 0.25);
  assert.equal(dailyProgress(status({ dailySent: 400, dailyLimit: 100 })), 1);
  assert.equal(dailyProgress(status({ dailyLimit: 0 })), 0);
  const now = 1_000_000;
  const queue = status({ nextAt: now + 30_000, intervalSeconds: 60 });
  assert.equal(intervalProgress(queue, now), 0.5);
  assert.equal(intervalProgress(queue, now + 90_000), 0);
  assert.equal(intervalProgress(status(), now), 0);
});
