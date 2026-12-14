import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { writeFile } from "node:fs/promises";
const runtime = await ModelRuntime.create({
  credentials: {
    read: async () => undefined,
    list: async () => [],
    modify: async (_p, fn) => fn(undefined),
    delete: async () => {},
  },
  modelsPath: null,
  refreshOnCreate: false,
});
const providers = runtime
  .getProviders()
  .filter((p) => p.auth.oauth?.login || p.auth.apiKey?.login)
  .map((p) => ({
    id: p.id,
    name: p.name || p.id,
    canOAuth: !!p.auth.oauth?.login,
    canApiKey: !!p.auth.apiKey?.login,
    subscription: p.auth.oauth?.isSubscription === true,
    configured: false,
    accounts: [],
  }));
providers.push({
  id: "custom",
  name: "自定义兼容接口",
  canOAuth: false,
  canApiKey: true,
  subscription: false,
  configured: false,
  accounts: [],
});
const allowed = new Set(providers.map((p) => p.id));
const models = runtime
  .getModels()
  .filter((m) => allowed.has(m.provider))
  .map((m) => ({ provider: m.provider, id: m.id, name: m.name }));
await writeFile(
  new URL("../src/features/settings/model-catalog.json", import.meta.url),
  JSON.stringify({ providers, models, preview: true }, null, 2) + "\n",
);
console.log(
  `Public preview catalog: ${providers.length} providers, ${models.length} models; no credentials included.`,
);
