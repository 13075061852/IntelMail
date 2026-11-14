import { test } from "node:test";
import assert from "node:assert/strict";
import {
  connectedProviders,
  connectedModels,
  reconcileModelSelection,
  type AuthSnapshot,
} from "../shared/auth";
const snapshot: AuthSnapshot = {
  providers: [
    {
      id: "openai",
      name: "OpenAI",
      canOAuth: false,
      canApiKey: true,
      subscription: false,
      configured: false,
      accounts: [],
    },
    {
      id: "openai-codex",
      name: "Codex",
      canOAuth: true,
      canApiKey: false,
      subscription: true,
      configured: true,
      accounts: [
        { id: "one", label: "Test account", type: "oauth", active: true },
      ],
    },
    {
      id: "deepseek",
      name: "DeepSeek",
      canOAuth: false,
      canApiKey: true,
      subscription: false,
      configured: false,
      accounts: [
        {
          id: "old",
          label: "Saved, signed out",
          type: "api_key",
          active: false,
        },
      ],
    },
  ],
  models: [
    { provider: "openai", id: "api-only", name: "API only" },
    ...Array.from({ length: 8 }, (_, i) => ({
      provider: "openai-codex",
      id: `model-${i}`,
      name: `Model ${i}`,
    })),
  ],
};
test("selection exposes active signed-in providers, not all supported or saved signed-out providers", () => {
  assert.deepEqual(
    connectedProviders(snapshot).map((p) => p.id),
    ["openai-codex"],
  );
  assert.deepEqual(connectedModels(snapshot, "openai"), []);
  assert.deepEqual(connectedModels(snapshot, "deepseek"), []);
});
test("all models are retained independently of the currently selected model", () => {
  const models = connectedModels(snapshot, "openai-codex");
  assert.equal(models.length, 8);
  assert.equal(models[7].id, "model-7");
  assert.deepEqual(
    reconcileModelSelection(snapshot, "openai-codex", "model-7"),
    { providerId: "openai-codex", modelId: "model-7" },
  );
});
test("signing out or selecting an unavailable provider falls back to a connected account", () => {
  assert.deepEqual(reconcileModelSelection(snapshot, "deepseek", "old-model"), {
    providerId: "openai-codex",
    modelId: "model-0",
  });
  const signedOut = structuredClone(snapshot);
  signedOut.providers[1].configured = false;
  signedOut.providers[1].accounts[0].active = false;
  assert.deepEqual(
    reconcileModelSelection(signedOut, "openai-codex", "model-7"),
    { providerId: "", modelId: "" },
  );
});
test("model IDs are deduplicated and unavailable saved selections are repaired", () => {
  const duplicate = {
    ...snapshot,
    models: [...snapshot.models, snapshot.models[1]],
  };
  assert.equal(connectedModels(duplicate, "openai-codex").length, 8);
  assert.equal(
    reconcileModelSelection(duplicate, "openai-codex", "removed").modelId,
    "model-0",
  );
});
