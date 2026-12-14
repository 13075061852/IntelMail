// Test-only Electron entry point. Production packages contain no test entry,
// environment switches, account fixtures, or simulated delivery routes.
import { app, Notification } from "electron";
import { dirname, basename, resolve } from "node:path";
import { tmpdir } from "node:os";
const norm = (value) => resolve(value).toLowerCase();
const temp = process.env.INTELMAIL_TEST_PROFILE;
if (
  !temp ||
  app.isPackaged ||
  norm(dirname(temp)) !== norm(tmpdir()) ||
  !basename(temp).startsWith("intelmail-smoke-") ||
  norm(app.getPath("userData")) !== norm(temp)
)
  throw new Error("A disposable smoke test profile is required");
const { Composer } = await import("../../dist-electron/electron/agent.js");
const { Mailer } = await import("../../dist-electron/electron/mailer.js");
const { ProductCatalogCache } =
  await import("../../dist-electron/electron/website/product-catalog.js");
const { ModelAuthService } =
  await import("../../dist-electron/electron/auth/model-auth.js");
Notification.isSupported = () => false;
const result = { researchCalls: 0, pending: false, sends: 0 };
const gate = Promise.withResolvers();
globalThis.imReview = { result, done: gate.resolve };
ProductCatalogCache.prototype.forWriting = async () => undefined;
ProductCatalogCache.prototype.refresh = async () => undefined;
Mailer.prototype.transportFor = async () => {
  result.sends++;
  throw new Error("The offline review cannot send anything");
};
ModelAuthService.prototype.withRuntime = async (_settings, work) =>
  work({ getModel: () => ({ id: "offline-mock" }) });
const generate = Composer.prototype.generate;
Composer.prototype.generate = function (...args) {
  this.context.dependencies.collectResearch = async () => {
    result.researchCalls++;
    return { sources: [], attempts: [], limitations: [] };
  };
  this.context.dependencies.searchResearch = async () => [];
  this.context.dependencies.createSession = async () => ({
    session: {
      async prompt(text) {
        if (!text.startsWith("{")) return;
        const data = JSON.parse(text);
        if (!data.customer || !data.draftOutput) return;
        result.input = {
          customer: data.customer,
          priorMention: text.includes("Original prospect research"),
          currentWebsite: data.customer.website,
          priorWebsite: data.sources?.[0]?.url,
          priorResearch: data.savedResearch,
          notesIncluded:
            data.customer.originalSpreadsheetData?.[0]?.InternalNote ===
            "fixture-only",
        };
        result.pending = true;
        await gate.promise;
        result.pending = false;
      },
      getLastAssistantText: () =>
        JSON.stringify({
          research: "Verified facts for the new customer",
          subject: "V2 from offline generation",
          body: "Hello,\n\nWould you like the catalog?",
          zhSubject: "离线生成的第二版",
          zhBody: "您好，\n\n需要产品目录吗？",
        }),
      abort: async () => gate.resolve(),
      dispose() {},
    },
  });
  return generate.apply(this, args);
};

if (process.env.INTELMAIL_TEST_SCENARIO === "mailbox")
  await import("./offline-mailbox.mjs");
if (process.env.INTELMAIL_TEST_SCENARIO === "website")
  await import("./offline-website.mjs");
if (process.env.INTELMAIL_TEST_SCENARIO === "lead")
  await import("./offline-lead.mjs");
if (process.env.INTELMAIL_TEST_SCENARIO === "updates")
  await import("./offline-updates.mjs");
await import("../../dist-electron/electron/main.js");
