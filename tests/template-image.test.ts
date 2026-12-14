import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyState } from "../shared/domain.js";
import {
  parseTemplateRecognition,
  templateImageSchema,
} from "../shared/composer/template-image.js";
import { Composer } from "../electron/agent.js";
import type { Store } from "../electron/store.js";
import type { ModelAuthService } from "../electron/auth/model-auth.js";

test("recognition parses structured email and refuses unreadable or empty results", () => {
  assert.equal(
    parseTemplateRecognition(
      '```json\n{"name":"模板","subject":"","body":"Hello\\n\\nWorld"}\n```',
    ).body,
    "Hello\n\nWorld",
  );
  for (const value of [
    '{"error":"unreadable"}',
    '{"name":"x","subject":"","body":""}',
    "not JSON",
  ]) {
    assert.throws(() => parseTemplateRecognition(value), /未能识别/);
  }
  assert.equal(
    templateImageSchema.safeParse({ dataUrl: "https://example.com/a.png" })
      .success,
    false,
  );
  assert.equal(
    templateImageSchema.safeParse({ dataUrl: "data:image/svg+xml;base64,AAAA" })
      .success,
    false,
  );
});

test("recognition submits image content through selected model and leaves templates unsaved", async () => {
  const dir = await mkdtemp(join(tmpdir(), "intelmail-image-"));
  const state = emptyState();
  state.demo = false;
  let disposed = false;
  let modality = ["text", "image"];
  let received: any;
  const store = { get: () => structuredClone(state) } as unknown as Store;
  const auth = {
    withRuntime: async (_: unknown, work: any) =>
      work({ getModel: () => ({ input: modality }) }),
  } as unknown as ModelAuthService;
  const composer = new Composer(store, dir, auth, {
    createSession: (async (options: any) => {
      assert.deepEqual(options.tools, []);
      return {
        session: {
          prompt: async (_: string, value: any) => {
            received = value;
          },
          getLastAssistantText: () =>
            JSON.stringify({
              name: "合作模板",
              subject: "Hello",
              body: "A visible email.",
            }),
          dispose: () => {
            disposed = true;
          },
          abort: async () => {},
        },
      };
    }) as any,
  });
  try {
    const result = await composer.inputs.recognizeTemplateImage({
      dataUrl: "data:image/png;base64,AAAA",
    });
    assert.equal(result.subject, "Hello");
    assert.deepEqual(received.images, [
      { type: "image", mimeType: "image/png", data: "AAAA" },
    ]);
    assert.equal(state.emailTemplates, undefined);
    assert.equal(disposed, true);
    assert.equal(composer.isRunning(), false);
    modality = ["text"];
    await assert.rejects(
      () =>
        composer.inputs.recognizeTemplateImage({
          dataUrl: "data:image/png;base64,AAAA",
        }),
      /不支持图片/,
    );
    assert.equal(composer.isRunning(), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
