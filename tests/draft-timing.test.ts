import { test } from "node:test";
import assert from "node:assert/strict";
import {
  draftDurationLabel,
  draftTimeLabel,
} from "../shared/mail/draft-timing.js";

test("draft time shows month-day and clock, with the year only when it differs", () => {
  const now = new Date("2026-05-06T09:00:00");
  assert.equal(
    draftTimeLabel(new Date("2026-05-03T07:05:00").toISOString(), now),
    "05-03 07:05",
  );
  assert.equal(
    draftTimeLabel(new Date("2025-12-31T23:59:00").toISOString(), now),
    "2025-12-31 23:59",
  );
  assert.equal(draftTimeLabel("not a date", now), "");
});

test("draft duration is human readable and never invents a value", () => {
  assert.equal(draftDurationLabel(0), "");
  assert.equal(draftDurationLabel(undefined), "");
  assert.equal(draftDurationLabel(Number.NaN), "");
  assert.equal(draftDurationLabel(4_200), "4 秒");
  assert.equal(draftDurationLabel(48_000), "48 秒");
  assert.equal(draftDurationLabel(192_000), "3 分 12 秒");
  assert.equal(draftDurationLabel(180_000), "3 分");
});
