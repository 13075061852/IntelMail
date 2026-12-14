import test from "node:test";
import assert from "node:assert/strict";
import { MailDrafts } from "../electron/mail/drafts";
import { SubscriptionThanks } from "../electron/website/subscription-thanks";
import {
  emptyState,
  type AppState,
  type SenderAccount,
} from "../shared/domain";
import { defaultSubscriptionThanks } from "../shared/website/subscription-thanks";
import type { WebsiteSubscriptions } from "../shared/website/inquiries";
import type { Store } from "../electron/store";

function fixture() {
  let saved: string | undefined;
  let workspace = emptyState();
  let connected = true;
  let available = true;
  let outcome: "sent" | "sending" = "sent";
  const deliveries: {
    to: string;
    account: string;
    senderId?: string;
    subject: string;
    body: string;
  }[] = [];
  const sender: SenderAccount = {
    id: "smtp:fixture",
    email: "team@example.com",
    label: "Test",
    transport: "smtp",
  };
  const config = {
    ...defaultSubscriptionThanks,
    enabled: true,
    senderId: sender.id,
    subject: "Welcome to the newsletter",
    body: "Thank you!",
  };
  const store = {
    get: () => structuredClone(workspace),
    snapshot: () => workspace,
    mutate: (modify: (state: AppState) => void) => {
      const next = structuredClone(workspace);
      modify(next);
      workspace = next;
    },
    runtimeCache: () => saved,
    saveRuntimeCache: (_key: string, value: string) => {
      saved = value;
    },
  };
  const drafts = new MailDrafts(
    store as unknown as Store,
    {
      status: () => ({ configured: false, connected: false, flow: "idle" }),
      readMessage: async () => {
        throw new Error("Unexpected mailbox read");
      },
    },
    undefined,
    (email) => email === sender.email,
  );
  const rows: WebsiteSubscriptions = [];
  const open = () =>
    new SubscriptionThanks(
      {
        isConnected: () => connected,
        run: async () =>
          connected
            ? { connected: true, subscriptions: rows }
            : { connected: false },
      },
      store,
      drafts,
      {
        senderAccounts: () => [sender],
        canSendAutomaticDraft: () => available,
        sendDraft: async (id, _version, options) => {
          assert.ok(options?.canSubmit());
          const draft = workspace.mailDrafts!.find(
            (candidate) => candidate.id === id,
          )!;
          deliveries.push({
            to: draft.to,
            account: draft.account,
            senderId: options?.senderId,
            subject: draft.subject,
            body: draft.body,
          });
          store.mutate((state) => {
            state.mailDrafts!.find((candidate) => candidate.id === id)!.status =
              outcome;
          });
          if (outcome === "sending") throw new Error("Submission result lost");
          return workspace.mailDrafts!.find(
            (candidate) => candidate.id === id,
          )!;
        },
      },
      () => {},
    );
  const add = (
    id: number,
    status: WebsiteSubscriptions[number]["status"] = "待处理",
  ) => {
    rows.unshift({
      id,
      email: `subscriber${id}@example.com`,
      locale: "en",
      status,
      created_at: "2026-11-18 00:00:00",
    });
  };
  return {
    open,
    config,
    add,
    deliveries,
    pause: (paused: boolean) =>
      store.mutate((s) => {
        s.automaticMailPaused = paused;
      }),
    connect: (value: boolean) => {
      connected = value;
    },
    ready: (value: boolean) => {
      available = value;
    },
    loseSendResult: () => {
      outcome = "sending";
    },
  };
}

test("thank-you automation baselines existing subscriptions and sends each new subscription only once", async () => {
  const f = fixture();
  f.add(7);
  let runner = f.open();
  await runner.poll();
  assert.equal(runner.status().rows?.length, 1);
  await runner.configure(f.config);
  f.add(8);
  f.add(9, "已回复");
  f.ready(false);
  await runner.poll();
  assert.equal(runner.status().outcomes[8], "pending");
  assert.equal(f.deliveries.length, 0);
  runner = f.open();
  f.ready(true);
  f.connect(false);
  await runner.poll();
  assert.equal(f.deliveries.length, 0);
  f.connect(true);
  await runner.poll();
  await runner.poll();
  assert.deepEqual(f.deliveries, [
    {
      to: "subscriber8@example.com",
      account: "team@example.com",
      senderId: "smtp:fixture",
      subject: "Welcome to the newsletter",
      body: "Thank you!",
    },
  ]);
  assert.equal(runner.status().outcomes[8], "sent");
  assert.equal(runner.status().outcomes[9], undefined);
});

test("an uncertain submission is retained across restart and never automatically retried", async () => {
  const f = fixture();
  const runner = f.open();
  await runner.configure(f.config);
  f.add(12);
  f.loseSendResult();
  await runner.poll();
  assert.equal(runner.status().outcomes[12], "uncertain");
  const restarted = f.open();
  await restarted.poll();
  assert.equal(restarted.status().outcomes[12], "uncertain");
  assert.equal(f.deliveries.length, 1);
  await restarted.configure({ ...f.config, enabled: false });
  f.add(13);
  await restarted.poll();
  assert.equal(f.deliveries.length, 1);
});

test("global pause preserves pending thank-you jobs and resume sends once", async () => {
  const f = fixture(),
    service = f.open();
  await service.configure(f.config);
  f.pause(true);
  f.add(16);
  await service.poll();
  assert.equal(service.status().outcomes[16], "pending");
  assert.equal(f.deliveries.length, 0);
  const restarted = f.open();
  await restarted.poll();
  assert.equal(f.deliveries.length, 0);
  f.pause(false);
  await restarted.poll();
  await restarted.poll();
  assert.equal(f.deliveries.length, 1);
});
