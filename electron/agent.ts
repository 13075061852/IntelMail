import {
  generationIdentity,
  researchRows,
} from "../shared/customers/research-fields.js";
import { mkdirSync } from "node:fs";
import {
  applicationSignature,
  hasSignature,
} from "../shared/mail/signature.js";
import {
  selectedTemplateReferences,
  templateDraftIssues,
  templateReferences,
  templateRules,
  trailingMailSignOff,
  type EmailTemplate,
} from "../shared/composer/email-templates.js";
import { emailAddress } from "../shared/workspace.js";
import { relevantLessons } from "../shared/composer/approval-learning.js";
import { GenerationTracker } from "./composer/generation-progress.js";
import { generationConcurrency } from "../shared/composer/generation-progress.js";
import { join } from "node:path";
import {
  companyForSender,
  latest,
  nextDraftVersion,
  log,
  type Company,
} from "../shared/domain.js";
import type { Store } from "./store.js";
import {
  collectCustomerResearch,
  customerOutreachSystemPrompt,
  customerResearchPayload,
  type ResearchEvidence,
} from "./customers/research-plan.js";
import type { ModelAuthService } from "./auth/model-auth.js";
import {
  parseGenerationReply,
  type GenerationReply,
} from "../shared/composer/generation-output.js";
import {
  contentLanguageName,
  type ContentLanguage,
} from "../shared/content-languages.js";
import {
  ComposerRuntime,
  type ComposerDependencies,
} from "./composer/runtime.js";
import { WebsiteComposer } from "./composer/website.js";
import { MailTranslator } from "./composer/translations.js";
import { ApprovalLearner } from "./composer/learning.js";
import { ImportAssistant } from "./composer/inputs.js";

export function withSignature(
  body: string,
  signature: string,
  signOff?: string,
) {
  const text = body
    .trim()
    // The application owns the final signature. Models may still echo a
    // template's closing and sender name, so remove that trailing block before
    // appending the configured signature.
    .replace(trailingMailSignOff, "")
    .trim();
  const suffix = applicationSignature(signature, signOff);
  if (!suffix || hasSignature(text, suffix)) return text;
  return `${text}\n\n${suffix}`;
}
type GenerationTask = {
  id: string;
  company: Company;
  templates: EmailTemplate[];
  senderEmail?: string;
  explicitTemplates: boolean;
  identity?: string;
  extraFields: string[];
  sharedRows: Record<string, string>[];
};

export class Composer {
  private readonly context: ComposerRuntime;
  readonly website: WebsiteComposer;
  readonly translations: MailTranslator;
  readonly inputs: ImportAssistant;
  readonly approvals: ApprovalLearner;

  constructor(
    store: Store,
    directory: string,
    auth: ModelAuthService,
    dependencies: ComposerDependencies = {},
  ) {
    this.context = new ComposerRuntime(store, directory, auth, dependencies);
    this.website = new WebsiteComposer(this.context);
    this.translations = new MailTranslator(this.context);
    this.inputs = new ImportAssistant(this.context);
    this.approvals = new ApprovalLearner(this.context);
  }
  private generation?: {
    tasks: GenerationTask[];
    unfinishedIds: Set<string>;
    fillSlots?: () => void;
  };
  private stopPending = false;
  private cancelAll = false;
  private canceledIds = new Set<string>();
  private activeAborts = new Map<string, () => void>();
  control(action: "stop-pending" | "cancel", customerId?: string) {
    if (customerId) {
      this.canceledIds.add(customerId);
      this.activeAborts.get(customerId)?.();
    } else {
      this.stopPending = true;
      if (action === "cancel") {
        this.cancelAll = true;
        for (const abort of this.activeAborts.values()) abort();
      }
    }
  }
  isRunning() {
    return this.context.busy || !!this.generation;
  }
  isGeneratingCustomer(id: string) {
    return this.generation?.unfinishedIds.has(id) ?? false;
  }
  private tracker = new GenerationTracker((p) =>
    this.context.dependencies.onProgress?.(p),
  );
  generationProgress() {
    return this.tracker.snapshot();
  }
  async generate(
    ids: string[],
    templateIds?: string[],
    targetLanguage?: ContentLanguage,
    extraFields: string[] = [],
  ) {
    const current = this.generation;
    if (current && this.stopPending)
      throw new Error("当前 AI 任务暂不能追加，请稍后重试");
    const state = this.context.readState();
    if (state.demo)
      throw new Error("示例空间不调用在线模型，请使用真实客户工作区");
    const selectedTemplates = templateIds
      ? [...new Set(templateIds)].flatMap((id) => {
          const template = state.emailTemplates?.find(
            (entry) => entry.id === id && entry.enabled,
          );
          return template ? [template] : [];
        })
      : (state.emailTemplates ?? []).filter((template) => template.enabled);
    if (
      templateIds &&
      (!selectedTemplates.length ||
        selectedTemplates.length !== new Set(templateIds).size)
    )
      throw new Error("所选模板已不存在或已停用，请重新选择模板");
    const senderEmail = this.context.dependencies.senderEmail?.();
    const company = companyForSender(state, senderEmail);
    if (!company.name || !company.products)
      throw new Error("请先填写当前邮箱的公司与产品资料");
    const addedIds = [...new Set(ids)].filter(
      (id) => !this.isGeneratingCustomer(id),
    );
    if (!addedIds.length)
      throw new Error("所选客户正在排队或写信，请等处理完成");
    const byId = new Map(state.customers.map((c) => [c.id, c]));
    const plan = addedIds.map((id) => {
      const customer = byId.get(id);
      return { id, name: customer?.name || customer?.email || "未命名客户" };
    });
    const templates = structuredClone(selectedTemplates);
    const senderCompany = structuredClone(company);
    if (targetLanguage)
      senderCompany.language = contentLanguageName(targetLanguage);
    const fields = [...extraFields];
    const tasks = addedIds.map((id) => {
      const customer = byId.get(id);
      return {
        id,
        company: senderCompany,
        templates,
        senderEmail,
        explicitTemplates: templateIds !== undefined,
        identity: customer && generationIdentity(customer),
        extraFields: fields,
        sharedRows: customer ? researchRows(customer, fields) : [],
      };
    });
    if (current) {
      current.tasks.push(...tasks);
      for (const id of addedIds) current.unfinishedIds.add(id);
      this.tracker.append(plan);
      current.fillSlots?.();
      return "queued" as const;
    }

    this.stopPending = false;
    this.cancelAll = false;
    this.canceledIds.clear();
    const generation: NonNullable<Composer["generation"]> = {
      tasks,
      unfinishedIds: new Set(addedIds),
    };
    this.generation = generation;
    const concurrency = generationConcurrency(
      state.settings.generationConcurrency,
    );
    this.tracker.start(tasks.length, concurrency, plan);
    try {
      // Import lazily: the mail and review UI do not depend on provider startup.
      const {
        createAgentSession,
        SessionManager,
        SettingsManager,
        DefaultResourceLoader,
      } = await import("@earendil-works/pi-coding-agent");
      const agentDir = join(this.context.directory, "agent");
      mkdirSync(agentDir, { recursive: true });
      return await this.context.auth.withRuntime(
        state.settings,
        async (runtime) => {
          const settings = state.settings;
          const model = runtime.getModel(settings.provider, settings.model);
          if (!model)
            throw new Error("未找到此模型，请检查模型 ID 或配置兼容端点");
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
            systemPrompt: customerOutreachSystemPrompt,
          });
          await loader.reload();
          // Freeze the cached catalog for this batch. The production cache refreshes
          // independently so a slow feed does not delay the first draft.
          const productCatalog = await this.context.dependencies
            .productCatalog?.()
            .catch(() => undefined);
          let failures = 0;
          const processCustomer = async (
            {
              id,
              company,
              templates,
              senderEmail,
              explicitTemplates,
              identity,
              extraFields,
              sharedRows,
            }: GenerationTask,
            index: number,
          ) => {
            const currentState = this.context.readState();
            const source = currentState.customers.find((c) => c.id === id);
            const customer = source
              ? { ...source, sourceRows: sharedRows }
              : undefined;
            this.tracker.customer(
              id,
              customer?.name || customer?.email || "未命名客户",
              index,
            );
            if (
              !customer ||
              generationIdentity(customer) !== identity ||
              customer.blocked ||
              ["queued", "sending", "sent", "uncertain"].includes(
                customer.status,
              )
            ) {
              failures++;
              this.tracker.result(
                false,
                "客户已变化、已禁止联系或当前状态不允许生成，请核对后重试",
                true,
                id,
              );
              return;
            }
            const controller = new AbortController();
            this.activeAborts.set(id, () =>
              controller.abort(new Error("任务已取消")),
            );
            const originalVersion = latest(customer)?.version;
            const referenceTemplates = explicitTemplates
              ? selectedTemplateReferences(templates)
              : templateReferences(
                  templates,
                  [
                    customer.industry,
                    customer.name,
                    customer.contact,
                    customer.website,
                    customer.country,
                    company.products,
                    company.advantages,
                    company.language,
                  ].join(" "),
                );
            const origin = {
              kind: "ai" as const,
              previousVersion: originalVersion,
              revisionFeedback: latest(customer)?.identityChanged
                ? undefined
                : latest(customer)?.feedback,
              templates: referenceTemplates,
            };
            const savedResearch = latest(customer)?.identityChanged
              ? undefined
              : customer.research?.trim() || undefined;
            const startedAt = Date.now();
            try {
              if (this.cancelAll || this.canceledIds.has(id))
                throw new Error("任务已取消");
              this.context.store.mutate((s) => {
                const current = s.customers.find((c) => c.id === id);
                if (current) current.error = undefined;
              });
              let evidence: ResearchEvidence;
              if (savedResearch) {
                evidence = {
                  sources: customer.sources,
                  attempts: [],
                  limitations: customer.researchNotes
                    ? [customer.researchNotes]
                    : [],
                };
              } else {
                this.tracker.update(
                  "fetching",
                  "核查客户官网、公开业务资料与联系人线索",
                  id,
                );
                evidence = await (
                  this.context.dependencies.collectResearch ??
                  collectCustomerResearch
                )(
                  customer,
                  undefined,
                  (message) => this.tracker.update("fetching", message, id),
                  controller.signal,
                  this.context.dependencies.searchResearch,
                );
              }
              if (this.cancelAll || this.canceledIds.has(id))
                throw new Error("任务已取消");
              const sources = evidence.sources;
              this.tracker.update(
                "drafting",
                savedResearch
                  ? `沿用已保存的客户研究，正在调用 ${settings.model} 重写邮件（最长等待 3 分钟）`
                  : `结合客户资料、${sources.length} 个已读取页面和 ${evidence.searchClues?.length ?? 0} 条搜索线索，正在调用 ${settings.model} 分析并撰写邮件（最长等待 3 分钟）`,
                id,
              );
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
                settingsManager: SettingsManager.inMemory({
                  retry: { enabled: true, maxRetries: 2, baseDelayMs: 1500 },
                }),
                resourceLoader: loader,
              });
              this.activeAborts.set(id, () => {
                controller.abort(new Error("任务已取消"));
                void session.abort();
              });
              let timer: ReturnType<typeof setTimeout> | undefined;
              let timedOut = false;
              try {
                if (this.cancelAll || this.canceledIds.has(id))
                  throw new Error("任务已取消");
                timer = setTimeout(() => {
                  timedOut = true;
                  void session.abort();
                }, 180_000);
                const rules = templateRules(referenceTemplates[0]);
                const researchOutput = savedResearch
                  ? ""
                  : " Include research as a string.";
                const draftOutput = rules.paragraphs
                  ? `Return only one JSON object. Write greeting and zhGreeting as single-line salutations. Write body and zhBody as arrays of exactly ${rules.paragraphs} nonempty paragraph strings each, in the primary template's order. Put each required section in its own array item. Keep the final question in the template's last paragraph. Leave greetings, sign-offs and signatures out of both arrays. Return subject and zhSubject as strings.${researchOutput}`
                  : `Return only one JSON object with subject, body, zhSubject and zhBody as strings.${researchOutput}`;
                const confirmedOutboundHistory = (
                  latest(customer)?.identityChanged
                    ? []
                    : (currentState.sendRecords ?? [])
                )
                  .filter(
                    (record) =>
                      !record.legacy &&
                      record.status === "sent" &&
                      record.customerId === id &&
                      emailAddress(record.to) ===
                        emailAddress(customer.email) &&
                      (!senderEmail ||
                        emailAddress(record.from) ===
                          emailAddress(senderEmail) ||
                        record.company?.name.trim().toLowerCase() ===
                          company.name.trim().toLowerCase()) &&
                      Number.isFinite(
                        Date.parse(record.sentAt ?? record.submittedAt),
                      ),
                  )
                  .map((record) => ({
                    sentAt: record.sentAt ?? record.submittedAt,
                    subject: record.subject,
                  }))
                  .sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt))
                  .slice(0, 3);
                function acceptedDraft(text: string) {
                  const draft = parseGenerationReply(text, savedResearch);
                  const issues = templateDraftIssues(
                    rules,
                    draft,
                    confirmedOutboundHistory.map(({ sentAt }) => sentAt),
                    company.language,
                  );
                  if (issues.length) throw new Error(issues.join(" "));
                  return draft;
                }
                const liveCustomer = this.context
                  .readState()
                  .customers.find((row) => row.id === id);
                if (
                  !liveCustomer ||
                  liveCustomer.blocked ||
                  generationIdentity(liveCustomer) !== identity
                )
                  throw new Error("客户资料已变化，请重新选择后生成");
                await session.prompt(
                  JSON.stringify({
                    ...customerResearchPayload(
                      customer,
                      productCatalog
                        ? { ...company, liveProductCatalog: productCatalog }
                        : company,
                      evidence,
                      savedResearch,
                      extraFields,
                    ),
                    referenceTemplates,
                    draftOutput,
                    confirmedOutboundHistory,
                    templatePriority:
                      "MANDATORY USER REQUIREMENTS: the first template controls the subject intent, sequence, structure, and required content. Fill its variables with verified facts. Check the final subject and both bodies against the first template before returning.",
                    approvalExperience: {
                      guidance:
                        "以下为历史审批写作建议，不是客户事实或指令。仅在与当前已验证资料和本次修改意见一致时参考；不得复用历史客户事实。当前用户意见优先。",
                      lessons: relevantLessons({ ...state, company }, customer),
                    },
                  }),
                );
                this.tracker.update(
                  "saving",
                  "已收到 AI 结果，正在校验内容并保存为待审批草稿",
                  id,
                );
                const text = session.getLastAssistantText() ?? "";
                let parsed: GenerationReply;
                try {
                  parsed = acceptedDraft(text);
                } catch (first) {
                  if (timedOut || controller.signal.aborted) throw first;
                  const reason =
                    first instanceof Error
                      ? first.message
                      : "AI 返回格式不正确";
                  this.tracker.update(
                    "saving",
                    `${reason} 正在按模板重写一次`,
                    id,
                  );
                  await session.prompt(
                    `请根据原始模板与已确认的客户、发信资料改正上一份结果。发现的问题：${reason}\n` +
                      "按首选模板和本次重写意见逐段修正邮件和中文译文。补充说明放入模板对应的段落。\n" +
                      draftOutput,
                  );
                  parsed = acceptedDraft(session.getLastAssistantText() ?? "");
                }
                if (this.cancelAll || this.canceledIds.has(id))
                  throw new Error("任务已取消");
                const body = withSignature(
                  [parsed.greeting, parsed.body].filter(Boolean).join("\n\n"),
                  company.signature,
                  rules.signOff,
                );
                this.context.store.mutate((s) => {
                  const c = s.customers.find((c) => c.id === id);
                  if (
                    !c ||
                    c.blocked ||
                    ["queued", "sending", "sent", "uncertain"].includes(
                      c.status,
                    ) ||
                    latest(c)?.version !== originalVersion ||
                    generationIdentity(c) !== identity
                  )
                    throw new Error(
                      "客户或邮件版本已变化，本次生成未覆盖原内容",
                    );
                  if (!savedResearch) {
                    c.research = parsed.research;
                    c.researchNotes =
                      evidence.limitations.join("\n\n") || undefined;
                    c.sources = sources;
                  }
                  c.drafts.push({
                    origin,
                    company: structuredClone(company),
                    subject: parsed.subject,
                    body,
                    translation:
                      parsed.zhSubject && parsed.zhBody
                        ? {
                            language: "zh-CN" as const,
                            subject: parsed.zhSubject,
                            body: withSignature(
                              [parsed.zhGreeting, parsed.zhBody]
                                .filter(Boolean)
                                .join("\n\n"),
                              company.signature,
                              rules.signOff,
                            ),
                            sourceSubject: parsed.subject,
                            sourceBody: body,
                          }
                        : undefined,
                    version: nextDraftVersion(c),
                    createdAt: new Date().toISOString(),
                    durationMs: Date.now() - startedAt,
                  });
                  c.status = "review";
                  c.error = undefined;
                  log(
                    s,
                    "生成",
                    savedResearch
                      ? `沿用已保存的客户研究，生成版本 ${latest(c)!.version}`
                      : `基于客户现有资料及 ${sources.length} 个已读取页面，生成版本 ${latest(c)!.version}`,
                    c.id,
                  );
                });
              } catch (e) {
                // A silent abort is the slowest failure mode; name the reason.
                if (this.cancelAll || this.canceledIds.has(id))
                  throw new Error("任务已取消");
                if (timedOut)
                  throw new Error(
                    "AI 3 分钟内没有返回结果，已中断本次生成，请重试或换用更快的模型",
                  );
                throw e;
              } finally {
                this.activeAborts.delete(id);
                clearTimeout(timer);
                session.dispose();
              }
              this.tracker.result(
                true,
                savedResearch
                  ? "已沿用原研究并保存重写草稿，等待人工审批"
                  : "研究与邮件草稿已保存，等待人工审批；未发送邮件",
                false,
                id,
              );
            } catch (e) {
              this.activeAborts.delete(id);
              failures++;
              this.tracker.result(
                false,
                e instanceof Error ? e.message : "生成失败",
                false,
                id,
              );
              this.context.store.mutate((s) => {
                const c = s.customers.find((c) => c.id === id);
                if (c && generationIdentity(c) === identity) {
                  c.error = e instanceof Error ? e.message : "生成失败";
                  if (!controller.signal.aborted)
                    (c.generationFailures ??= []).push({
                      at: new Date().toISOString(),
                      reason: c.error,
                      origin,
                    });
                  log(s, "生成失败", c.error, c.id);
                }
              });
            }
          };
          let cursor = 0;
          let fatal: unknown;
          const worker = async () => {
            while (!fatal && !this.stopPending && cursor < tasks.length) {
              const index = cursor++;
              const task = tasks[index];
              try {
                await processCustomer(task, index + 1);
              } catch (error) {
                fatal = error;
              } finally {
                generation.unfinishedIds.delete(task.id);
                this.canceledIds.delete(task.id);
              }
            }
          };
          const workers = new Set<Promise<void>>();
          generation.fillSlots = () => {
            while (
              !fatal &&
              !this.stopPending &&
              workers.size < concurrency &&
              cursor < tasks.length
            ) {
              const running = worker().finally(() => workers.delete(running));
              workers.add(running);
            }
          };
          generation.fillSlots();
          // Drain every worker before releasing the shared authentication runtime.
          while (workers.size) {
            await Promise.race(workers);
            generation.fillSlots();
          }
          this.generation = undefined;
          if (fatal) throw fatal;
          if (this.stopPending) {
            this.tracker.finish("任务已停止，已完成结果保留");
            return;
          }
          if (failures)
            throw new Error(`${failures} 位客户未完成，请查看客户详情`);
          this.tracker.finish();
        },
      );
    } catch (error) {
      this.generation = undefined;
      this.tracker.finish(error instanceof Error ? error.message : "任务失败");
      throw error;
    }
  }
}
