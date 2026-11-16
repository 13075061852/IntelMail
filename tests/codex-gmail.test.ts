import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CodexGmailService,
  CODEX_GMAIL_ID,
  codexEnvironment,
  codexResult,
  codexMessage,
  type CodexTransport,
} from "../electron/codex-gmail";
import { emptyState } from "../shared/domain";
import { GmailFailure } from "../electron/mail-types";
import { Mailer } from "../electron/mailer";
import type { Store } from "../electron/store";

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "intelmail-codex-test-"));
  const state = emptyState(),
    values = new Map<string, string>();
  const calls: { method: string; params: any }[] = [];
  let stopped = () => {},
    email = "fixture@example.com",
    toolError = false,
    unread = true,
    callable = true;
  let inboxIds = ["message1"];
  const store = {
    get: () => structuredClone(state),
    secret: (k: string) => values.get(k),
    setSecret: (k: string, v: string) => {
      values.set(k, v);
    },
    deleteSecret: (k: string) => {
      values.delete(k);
    },
    mutate: (fn: any) => fn(state),
  };
  const summaries = [
    "get_profile",
    "search_emails",
    "read_email",
    "send_email",
    "batch_modify_email",
    "delete_emails",
    "archive_emails",
  ].map((name) => ({
    name,
    isEnabled: true,
    isReadOnly: ["get_profile", "search_emails", "read_email"].includes(name),
  }));
  let count = 0;
  const transport: CodexTransport = {
    close() {
      stopped();
    },
    async request(method, params: any) {
      calls.push({ method, params });
      if (method === "initialize") return {};
      if (method === "app/installed")
        return { apps: [{ id: CODEX_GMAIL_ID, enabled: true, callable }] };
      if (method === "app/read")
        return { apps: [{ id: CODEX_GMAIL_ID, toolSummaries: summaries }] };
      if (method === "thread/start")
        return { thread: { id: "thread" + ++count } };
      if (method === "mcpServer/tool/call") {
        if (toolError)
          return {
            isError: true,
            content: [{ type: "text", text: "sensitive-provider-detail" }],
          };
        const tool = params.tool;
        if (tool === "gmail.get_profile")
          return { structuredContent: { email }, isError: false };
        if (tool === "gmail.search_emails")
          return {
            structuredContent: {
              emails: inboxIds.map((id) => ({
                id,
                from_: "sender@example.com",
                subject: "test",
                snippet: "preview",
                labels: unread ? ["INBOX", "UNREAD"] : ["INBOX"],
                email_ts: "2026-01-01",
              })),
            },
            isError: false,
          };
        if (tool === "gmail.read_email")
          return {
            structuredContent: {
              id: params.arguments.message_id || "message1",
              label_ids: unread ? ["INBOX", "UNREAD"] : ["INBOX"],
              payload: {
                mime_type: "text/html",
                headers: [{ name: "Subject", value: "Test" }],
                body: {
                  content:
                    '<script>bad()</script><p>Hello</p><img src="https://tracker.invalid">',
                },
              },
            },
            isError: false,
          };
        if (tool === "gmail.batch_modify_email") {
          unread = params.arguments.add_labels.includes("UNREAD");
          return { structuredContent: { success: true } };
        }
        if (tool === "gmail.send_email")
          return {
            structuredContent: {
              id: "fake-sent-id",
              thread_id: "fake-thread-id",
            },
            isError: false,
          };
      }
      throw new Error("Unexpected method");
    },
  };
  const service = new CodexGmailService(
    store,
    directory,
    async () => "PROXY 127.0.0.1:17890",
    () => {},
    (_exe, _cwd, _env, onStopped) => {
      stopped = onStopped;
      return transport;
    },
    async () => "C:/fake/codex.exe",
  );
  return {
    service,
    store,
    state,
    values,
    calls,
    summaries,
    setEmail: (v: string) => {
      email = v;
    },
    setError: () => {
      toolError = true;
    },
    setCallable: (v: boolean) => {
      callable = v;
    },
    setInboxIds: (v: string[]) => {
      inboxIds = v;
    },
    stop: () => stopped(),
    cleanup: async () => {
      service.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
test("Codex adapter connects through official RPC without tokens, model turns or write tools", async () => {
  const f = await fixture();
  try {
    await f.service.connect();
    assert.equal(f.service.status().connected, true);
    assert.equal(f.service.status().provider, "codex");
    assert.equal(f.state.settings.mailTransport, "codex-gmail");
    assert.equal(f.state.queuePaused, true);
    assert.deepEqual([...f.values.keys()], ["codex-gmail:account"]);
    const thread = f.calls.find((c) => c.method === "thread/start")!.params;
    assert.equal(thread.ephemeral, true);
    assert.equal(thread.sandbox, "read-only");
    assert.equal(thread.config["features.hooks"], false);
    assert.deepEqual(thread.config.mcp_servers, {});
    assert.equal(
      thread.config.apps[CODEX_GMAIL_ID].tools.send_email.enabled,
      false,
    );
    assert.equal(
      thread.config.apps[CODEX_GMAIL_ID].tools.delete_emails.enabled,
      false,
    );
    assert.ok(!f.calls.some((c) => c.method === "turn/start"));
    assert.ok(
      f.calls
        .filter((c) => c.method === "mcpServer/tool/call")
        .every((c) => c.params.tool === "gmail.get_profile"),
    );
  } finally {
    await f.cleanup();
  }
});
test("installed but non-callable Gmail is not reported as connected", async () => {
  const f = await fixture();
  try {
    f.setCallable(false);
    await assert.rejects(
      () => f.service.connect(),
      /安装 Gmail 插件并完成邮箱授权/,
    );
    assert.equal(f.service.status().connected, false);
    assert.equal(f.values.size, 0);
  } finally {
    await f.cleanup();
  }
});
test("unexpected or writable profile annotations fail closed", async () => {
  const f = await fixture();
  try {
    f.summaries.find((s) => s.name === "get_profile")!.isReadOnly = false;
    await assert.rejects(() => f.service.connect(), /只读工具/);
    assert.equal(f.values.size, 0);
  } finally {
    await f.cleanup();
  }
});
test("Codex inbox preserves safe remote images without executing scripts", async () => {
  const f = await fixture();
  try {
    await f.service.connect();
    const inbox = await f.service.inbox();
    assert.equal(inbox[0].unread, true);
    const mail = await f.service.readMessage(inbox[0].id);
    assert.equal(mail.body, "Hello");
    assert.match(mail.htmlBody ?? "", /<img src="https:\/\/tracker\.invalid">/);
    assert.ok(!f.calls.some((c) => c.params?.tool === "gmail.send_email"));
  } finally {
    await f.cleanup();
  }
});
test("Codex write adapter sends only explicit recipient and approved plain text; no hidden copies", async () => {
  const f = await fixture();
  try {
    await f.service.connect();
    await f.service.send({
      from: "fixture@example.com",
      to: "recipient@example.com",
      subject: "Approved",
      text: "Approved body",
      messageId: "<test@example.com>",
    });
    const send = f.calls.find((c) => c.params?.tool === "gmail.send_email")!
      .params.arguments;
    assert.deepEqual(send, {
      to: "recipient@example.com",
      subject: "Approved",
      from_address: "fixture@example.com",
      cc: "",
      bcc: "",
      payload: {
        mime_type: "text/plain",
        charset: "UTF-8",
        body: { content: "Approved body" },
      },
      response_fields: ["id", "thread_id"],
    });
    const threads = f.calls.filter((c) => c.method === "thread/start");
    assert.equal(threads.length, 2);
    assert.equal(
      threads[1].params.config.apps[CODEX_GMAIL_ID].tools.send_email.enabled,
      true,
    );
    assert.equal(
      threads[1].params.config.apps[CODEX_GMAIL_ID].tools.delete_emails.enabled,
      false,
    );
  } finally {
    await f.cleanup();
  }
});
test("Codex account mismatch prevents sending and a stopped server pauses the queue", async () => {
  const f = await fixture();
  try {
    await f.service.connect();
    f.state.queuePaused = false;
    f.setEmail("other@example.com");
    await assert.rejects(
      () =>
        f.service.send({
          from: "fixture@example.com",
          to: "recipient@example.com",
          subject: "test",
          text: "test",
          messageId: "<test@example.com>",
        }),
      (e) => e instanceof GmailFailure && e.code === "EAUTH",
    );
    assert.ok(!f.calls.some((c) => c.params?.tool === "gmail.send_email"));
    assert.equal(f.state.queuePaused, true);
    f.stop();
    assert.equal(f.service.status().connected, false);
    assert.equal(f.state.queuePaused, true);
  } finally {
    await f.cleanup();
  }
});
test("Codex result errors never reflect provider strings and environment excludes unrelated credentials", () => {
  assert.throws(
    () =>
      codexResult({
        isError: true,
        content: [{ type: "text", text: "secret-token" }],
      }),
    (e) => e instanceof Error && !e.message.includes("secret-token"),
  );
  const env = codexEnvironment("http://127.0.0.1:17890", {
    PATH: "fake-path",
    OPENAI_API_KEY: "not-real",
    ELECTRON_RUN_AS_NODE: "1",
    PI_PRIVATE_TOKEN: "not-real",
    CODEX_HOME: "C:/wrong-auth",
  });
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.PI_PRIVATE_TOKEN, undefined);
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  assert.notEqual(env.CODEX_HOME, "C:/wrong-auth");
  assert.equal(env.HTTPS_PROXY, "http://127.0.0.1:17890");
  assert.equal(
    codexMessage({ id: "abc", labels: [], snippet: "x" }).subject,
    "（无主题）",
  );
});
test("approved Codex queue records the provider message ID and submits once", async () => {
  const f = await fixture();
  try {
    await f.service.connect();
    f.state.queuePaused = false;
    f.state.demo = false;
    f.state.customers = [
      {
        id: "client1",
        name: "test",
        email: "recipient@example.com",
        website: "",
        country: "",
        contact: "",
        industry: "",
        blocked: false,
        status: "queued",
        sources: [],
        drafts: [
          {
            version: 2,
            approvedVersion: 2,
            createdAt: new Date().toISOString(),
            subject: "Approved",
            body: "Approved text",
          },
        ],
      },
    ];
    const mailer = new Mailer(
      f.store as unknown as Store,
      async () => "DIRECT",
      f.service,
    );
    await mailer.tick();
    assert.equal(f.state.customers[0].status, "sent");
    assert.equal(f.state.customers[0].providerMessageId, "fake-sent-id");
    await mailer.tick();
    assert.equal(
      f.calls.filter((c) => c.params?.tool === "gmail.send_email").length,
      1,
    );
  } finally {
    await f.cleanup();
  }
});
test("read-state updates are restricted to one UNREAD label and a separate non-sending session", async () => {
  const f = await fixture();
  try {
    await f.service.connect();
    assert.equal(f.service.status().readStateSupported, true);
    const result = await f.service.setUnread("message1", false);
    assert.deepEqual(result, { id: "message1", unread: false });
    const call = f.calls.find(
      (c) => c.params?.tool === "gmail.batch_modify_email",
    )!;
    assert.deepEqual(call.params.arguments, {
      message_ids: ["message1"],
      add_labels: [],
      remove_labels: ["UNREAD"],
    });
    const threads = f.calls.filter((c) => c.method === "thread/start");
    const tools = threads.at(-1)!.params.config.apps[CODEX_GMAIL_ID].tools;
    assert.equal(tools.batch_modify_email.enabled, true);
    assert.equal(tools.send_email.enabled, false);
    assert.equal(tools.delete_emails.enabled, false);
    await f.service.setUnread("message1", true);
    assert.equal((await f.service.readMessage("message1")).unread, true);
    assert.ok(!f.calls.some((c) => c.params?.tool === "gmail.send_email"));
  } finally {
    await f.cleanup();
  }
});
test("missing label permission never pretends a message is remotely marked read", async () => {
  const f = await fixture();
  try {
    f.summaries.find((t) => t.name === "batch_modify_email")!.isEnabled = false;
    await f.service.connect();
    assert.equal(f.service.status().readStateSupported, false);
    await assert.rejects(
      () => f.service.setUnread("message1", false),
      /未开放/,
    );
    assert.ok(
      !f.calls.some((c) => c.params?.tool === "gmail.batch_modify_email"),
    );
  } finally {
    await f.cleanup();
  }
});
test("HTML-only mail retains paragraph breaks and preserves safe images for opt-in rendering", () => {
  const m = codexMessage(
    {
      id: "html1",
      label_ids: [],
      payload: {
        mime_type: "text/html",
        body: {
          content:
            '<div><p>First</p><p>Second<br>Third</p><script>private()</script><img src="https://tracker.invalid"></div>',
        },
      },
    },
    true,
  );
  assert.match(m.body!, /First\n\nSecond\nThird/);
  assert.match(m.htmlBody!, /First/);
  assert.match(m.htmlBody!, /<img src="https:\/\/tracker\.invalid">/);
  assert.ok(!m.body!.includes("private()"));
  assert.ok(!m.body!.includes("tracker.invalid"));
});
test("newsletter layout styles survive sanitizing while unsafe CSS is dropped", () => {
  const m = codexMessage(
    {
      id: "styled1",
      label_ids: [],
      payload: {
        mime_type: "text/html",
        body: {
          content:
            '<html><head><style>.card{width:600px}@import url("https://track.invalid/a.css");</style></head><body>' +
            '<table width="600" cellpadding="0" cellspacing="0" style="width:600px;border-collapse:collapse"><tr>' +
            '<td width="40%" align="center" style="width:240px;vertical-align:top">\u67e5\u770b</td></tr></table>' +
            '<a href="https://example.com" onclick="steal()" style="background:url(https://tracker.invalid/p.gif)">open</a>' +
            '<div style="position:fixed;top:0;expression(alert(1))">x</div>' +
            '<p style="color:#123456">body copy</p></body></html>',
        },
      },
    },
    true,
  );
  const html = m.htmlBody!;
  assert.match(html, /<table width="600" cellpadding="0" cellspacing="0"/);
  assert.match(html, /style="width:600px;border-collapse:collapse"/);
  assert.match(html, /width="40%" align="center"/);
  assert.match(html, /style="width:240px;vertical-align:top"/);
  assert.match(html, /style="color:#123456"/);
  assert.match(html, /\.card\{width:600px\}/);
  assert.doesNotMatch(html, /@import/);
  assert.doesNotMatch(html, /url\(/i);
  assert.doesNotMatch(html, /onclick|expression|position:fixed/i);
  assert.doesNotMatch(html, /tracker\.invalid|track\.invalid/);
  // The text fallback must stay readable and free of CSS noise.
  assert.match(m.body!, /查看/);
  assert.match(m.body!, /body copy/);
  assert.doesNotMatch(m.body!, /width:600px|\.card/);
});
test("mixed HTML and plain mail prefers readable HTML and removes image placeholders", () => {
  const m = codexMessage(
    {
      id: "mixed1",
      label_ids: [],
      payload: {
        mime_type: "multipart/alternative",
        parts: [
          {
            mime_type: "text/plain",
            body: { content: "[image: Google]\\nPlain fallback" },
          },
          {
            mime_type: "text/html",
            body: {
              content:
                '<p>Readable <a href="https://example.com"></a>mail</p><img src="tracker">',
            },
          },
        ],
      },
    },
    true,
  );
  assert.match(m.body!, /Readable https:\/\/example\.commail/);
  assert.ok(!m.body!.includes("[image:"));
});
test("missing or invalid labels are never silently shown as read", () => {
  assert.throws(() => codexMessage({ id: "unknownlabels" }), /已读状态/);
  assert.throws(
    () => codexMessage({ id: "invalidlabels", labels: "UNREAD" }),
    /已读状态/,
  );
});
test("background inbox polling stops before reading another bound Google account", async () => {
  const f = await fixture();
  try {
    await f.service.connect();
    f.setEmail("other@example.com");
    await assert.rejects(() => f.service.inbox(), /账号已更换/);
    assert.equal(f.service.status().connected, false);
    assert.ok(!f.calls.some((c) => c.params?.tool === "gmail.search_emails"));
    assert.equal(f.state.queuePaused, true);
  } finally {
    await f.cleanup();
  }
});
test("Codex send cannot bypass the existing approval queue", async () => {
  const f = await fixture();
  try {
    await f.service.connect();
    f.state.queuePaused = false;
    f.state.demo = false;
    f.state.customers = [
      {
        id: "client1",
        name: "test",
        email: "recipient@example.com",
        website: "",
        country: "",
        contact: "",
        industry: "",
        blocked: false,
        status: "queued",
        sources: [],
        drafts: [
          {
            version: 2,
            approvedVersion: 1,
            createdAt: new Date().toISOString(),
            subject: "test",
            body: "test",
          },
        ],
      },
    ];
    const mailer = new Mailer(
      f.store as unknown as Store,
      async () => "DIRECT",
      f.service,
    );
    await mailer.tick();
    assert.equal(f.state.customers[0].status, "review");
    assert.ok(!f.calls.some((c) => c.params?.tool === "gmail.send_email"));
  } finally {
    await f.cleanup();
  }
});

test("marks many messages with one batched label write and one confirmation", async () => {
  const f = await fixture();
  try {
    await f.service.connect();
    f.setInboxIds(["a1", "a2", "a3"]);
    const result = await f.service.setUnreadMany(
      ["a1", "a2", "a3", "a2"],
      false,
    );
    assert.deepEqual(result, { ids: ["a1", "a2", "a3"], unread: false });
    const batches = f.calls.filter(
      (c) => c.params?.tool === "gmail.batch_modify_email",
    );
    assert.equal(batches.length, 1);
    assert.deepEqual(batches[0].params.arguments, {
      message_ids: ["a1", "a2", "a3"],
      add_labels: [],
      remove_labels: ["UNREAD"],
    });
    const searches = f.calls.filter(
      (c) => c.params?.tool === "gmail.search_emails",
    );
    assert.equal(searches.length, 1);
    assert.equal(
      f.calls.filter((c) => c.params?.tool === "gmail.read_email").length,
      0,
    );
    assert.ok(!f.calls.some((c) => c.params?.tool === "gmail.send_email"));
  } finally {
    await f.cleanup();
  }
});
test("bulk read-state writes are chunked, reject unknown tools and never touch other labels", async () => {
  const f = await fixture();
  try {
    await f.service.connect();
    f.setInboxIds(Array.from({ length: 150 }, (_, i) => "m" + i));
    await f.service.setUnreadMany(
      Array.from({ length: 150 }, (_, i) => "m" + i),
      true,
    );
    const batches = f.calls.filter(
      (c) => c.params?.tool === "gmail.batch_modify_email",
    );
    assert.equal(batches.length, 2);
    assert.deepEqual(batches[0].params.arguments.add_labels, ["UNREAD"]);
    assert.deepEqual(batches[0].params.arguments.remove_labels, []);
    assert.equal(batches[0].params.arguments.message_ids.length, 100);
    assert.equal(batches[1].params.arguments.message_ids.length, 50);
    await assert.rejects(
      () => f.service.setUnreadMany(["bad id!"], false),
      /Invalid/,
    );
    await assert.rejects(() => f.service.setUnreadMany([], false), /选择/);
  } finally {
    await f.cleanup();
  }
});
