import { mkdirSync } from "node:fs";
import {
  learningExample,
  learningSystemPrompt,
} from "../../shared/composer/approval-learning.js";
import { join } from "node:path";
import { log } from "../../shared/domain.js";
import type { ComposerRuntime } from "./runtime.js";

export class ApprovalLearner {
  constructor(private readonly context: ComposerRuntime) {}
  private learningQueue: Promise<void> = Promise.resolve();
  /** Snapshot approvals before later edits; serialize independent, tool-free sessions. */
  learnApprovals(ids: string[]) {
    const state = this.context.readState();
    const selected = new Set(ids);
    const examples = state.customers
      .filter((c) => selected.has(c.id))
      .map((c) => learningExample(state, c))
      .filter((e) => !!e);
    for (const example of examples) {
      this.learningQueue = this.learningQueue
        .then(() =>
          this.context.trackTask(async () => {
            if (
              this.context
                .readState()
                .approvalLessons?.some(
                  (l) => l.key === example.key && l.company === example.company,
                )
            )
              return;
            const {
              createAgentSession,
              SessionManager,
              SettingsManager,
              DefaultResourceLoader,
            } = await import("@earendil-works/pi-coding-agent");
            const agentDir = join(this.context.directory, "agent");
            mkdirSync(agentDir, { recursive: true });
            await this.context.auth.withRuntime(
              state.settings,
              async (runtime) => {
                const model = runtime.getModel(
                  state.settings.provider,
                  state.settings.model,
                );
                if (!model) throw new Error("未找到经验总结模型");
                const settingsManager = SettingsManager.inMemory({
                  retry: { enabled: true, maxRetries: 2, baseDelayMs: 1500 },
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
                  systemPrompt: learningSystemPrompt,
                });
                await loader.reload();
                const { session } = await (
                  this.context.dependencies.createSession ?? createAgentSession
                )({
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
                }, 90000);
                try {
                  await session.prompt(JSON.stringify(example));
                  if (timedOut) throw new Error("经验总结超时");
                  const summary = (session.getLastAssistantText() ?? "")
                    .trim()
                    .slice(0, 1200);
                  if (!summary) throw new Error("模型未返回经验总结");
                  this.context.store.mutate((s) => {
                    if (
                      s.demo ||
                      s.company.name !== example.company ||
                      !s.customers.some(
                        (c) =>
                          `${c.id}:${c.drafts.at(-1)?.version}` === example.key,
                      )
                    )
                      return;
                    s.approvalLessons = [
                      ...(s.approvalLessons ?? []).filter(
                        (l) => l.key !== example.key,
                      ),
                      {
                        key: example.key,
                        company: example.company,
                        industry: example.industry,
                        country: example.country,
                        language: example.language,
                        summary,
                        createdAt: new Date().toISOString(),
                      },
                    ].slice(-100);
                    log(s, "审批经验已学习", summary);
                  });
                } finally {
                  clearTimeout(timer);
                  session.dispose();
                }
              },
            );
          }),
        )
        .catch(() => {
          this.context.store.mutate((s) =>
            log(s, "审批经验总结未完成", "不影响审批和发送；本次未新增经验。"),
          );
        });
    }
  }
}
