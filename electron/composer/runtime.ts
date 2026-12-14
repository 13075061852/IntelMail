import { mkdirSync } from "node:fs";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Api, Model, TextContent } from "@earendil-works/pi-ai";
import type { GenerationProgress } from "../../shared/composer/generation-progress.js";
import { join } from "node:path";
import type { Store } from "../store.js";
import {
  collectCustomerResearch,
  type ResearchSearchResult,
} from "../customers/research-plan.js";
import type { ModelAuthService } from "../auth/model-auth.js";
import type { ProductCatalog } from "../website/product-catalog.js";

export type ComposerDependencies = {
  onProgress?: (progress: GenerationProgress) => void;
  collectResearch?: typeof collectCustomerResearch;
  searchResearch?: (
    query: string,
    limit: number,
    signal?: AbortSignal,
  ) => Promise<ResearchSearchResult[]>;
  /** Optional only in tests; desktop supplies the live company catalog. */
  productCatalog?: () => Promise<ProductCatalog | undefined>;
  /** Current mailbox sender, used to select its company profile. */
  senderEmail?: () => string | undefined;
  createSession?: typeof import("@earendil-works/pi-coding-agent").createAgentSession;
};

export class ComposerRuntime {
  private activeTasks = 0;
  get busy() {
    return this.activeTasks > 0;
  }
  constructor(
    readonly store: Store,
    readonly directory: string,
    readonly auth: ModelAuthService,
    readonly dependencies: ComposerDependencies,
  ) {}
  readState() {
    return this.store.snapshot?.() ?? this.store.get();
  }
  async trackTask<T>(work: () => Promise<T>): Promise<T> {
    this.activeTasks++;
    try {
      return await work();
    } finally {
      this.activeTasks--;
    }
  }

  /**
   * Structured text tasks use a single, tool-free model call. In production use the
   * runtime directly instead of constructing an agent session and reloading
   * resources for every mail. The injected-session path remains for tests.
   */
  async structuredText(
    runtime: ModelRuntime,
    model: Model<Api>,
    systemPrompt: string,
    payload: unknown,
    operation = "翻译",
    timeoutMs = 90_000,
    disableReasoning = false,
  ) {
    const request = JSON.stringify(payload);
    const createSession = this.dependencies.createSession;
    if (!createSession) {
      const context = {
        systemPrompt,
        messages: [
          { role: "user" as const, content: request, timestamp: Date.now() },
        ],
      };
      const options = {
        toolChoice: "none" as const,
        ...(disableReasoning ? {} : { reasoning: "minimal" as const }),
        // The Codex subscription endpoint rejects the sampling parameter.
        ...(model.api === "openai-codex-responses" ? {} : { temperature: 0 }),
        maxRetries: 0,
        timeoutMs,
      };
      const response = await runtime.completeSimple(model, context, options);
      if (response.stopReason !== "stop")
        throw new Error(
          response.errorMessage || `${operation}未完成，请稍后重试`,
        );
      return response.content
        .filter((part): part is TextContent => part.type === "text")
        .map((part) => part.text)
        .join("")
        .trim();
    }
    const { SessionManager, SettingsManager, DefaultResourceLoader } =
      await import("@earendil-works/pi-coding-agent");
    const agentDir = join(this.directory, "agent");
    mkdirSync(agentDir, { recursive: true });
    const settingsManager = SettingsManager.inMemory({
      retry: { enabled: false, maxRetries: 0, baseDelayMs: 0 },
    });
    const loader = new DefaultResourceLoader({
      cwd: agentDir,
      agentDir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noContextFiles: true,
      noPromptTemplates: true,
      noThemes: true,
      systemPrompt,
    });
    await loader.reload();
    const { session } = await createSession({
      cwd: agentDir,
      agentDir,
      modelRuntime: runtime,
      model,
      tools: [],
      noTools: "all",
      sessionManager: SessionManager.inMemory(),
      settingsManager,
      resourceLoader: loader,
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      void session.abort();
    }, timeoutMs);
    try {
      await session.prompt(request);
      if (timedOut) throw new Error(`${operation}超时，请稍后重试`);
      return session.getLastAssistantText() ?? "";
    } finally {
      clearTimeout(timer);
      session.dispose();
    }
  }
}
