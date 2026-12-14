import { test } from "node:test";
import assert from "node:assert/strict";
import { IpcActivity } from "../electron/ipc/activity.js";

test("an active write blocks workspace changes, read-only polling does not", async () => {
  const activity = new IpcActivity();
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const poll = activity.run(
    "website:inquiries",
    { type: "list" },
    false,
    () => wait,
  );
  assert.equal(activity.busy(), false);
  const read = activity.run("mail:timeline-sent", {}, false, () => wait);
  assert.equal(activity.busy(), true);
  assert.equal(
    await activity.run("workspace", { type: "backup-restore" }, false, () =>
      activity.hasOtherWork(),
    ),
    true,
  );
  finish();
  await Promise.all([poll, read]);
  assert.equal(
    await activity.run("workspace", { type: "backup-restore" }, false, () =>
      activity.hasOtherWork(),
    ),
    false,
  );
  assert.equal(activity.busy(), false);
});

test("concurrent changes of accounts are rejected but a user can still cancel login", async () => {
  const activity = new IpcActivity();
  let release!: () => void;
  const signIn = activity.run(
    "gmail:action",
    { type: "connect-google" },
    false,
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  await assert.rejects(
    activity.run("command", { type: "settings" }, false, () => {}),
    /切换账号/,
  );
  await activity.run("gmail:action", { type: "cancel" }, false, () =>
    release(),
  );
  await signIn;
  await assert.rejects(
    activity.run("command", { type: "settings" }, false, () => {
      throw new Error("fixture");
    }),
    /fixture/,
  );
  await activity.run("command", { type: "settings" }, false, () => {});
  assert.equal(activity.busy(), false);
});

test("sample customers cannot cause provider writes or site edits", async () => {
  const activity = new IpcActivity();
  let called = false;
  for (const channel of [
    "gmail:delete-many",
    "mail:draft-action",
    "leads:start",
    "website:inquiries",
    "website:upload-news-image",
  ]) {
    await assert.rejects(
      activity.run(channel, { type: "product-delete" }, true, () => {
        called = true;
      }),
      /示例空间/,
    );
  }
  assert.equal(called, false);
  assert.equal(
    await activity.run("website:inquiries", { type: "list" }, true, () => 42),
    42,
  );
});
