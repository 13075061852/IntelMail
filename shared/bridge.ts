import type {
  ImportAnalysis,
  DraftTranslation,
  SenderAccount,
  AppState,
  Command,
} from "./models.js";

// All renderer capabilities are declared here. Expose only the matching methods in preload.
export interface Bridge {
  writeWebsiteNews(
    request: import("./website/news.js").WebsiteNewsWrite,
  ): Promise<import("./website/news.js").WebsiteNewsWritten>;
  translateWebsiteNews(
    request: import("./website/news.js").WebsiteNewsTranslate,
  ): Promise<import("./website/news.js").WebsiteNewsTranslation>;
  translateWebsiteNewsBatch(
    request: import("./website/news.js").WebsiteNewsTranslateBatch,
  ): Promise<import("./website/news.js").WebsiteNewsTranslationBatch>;
  translateWebsiteProduct(
    request: import("./website/product-languages.js").WebsiteProductTranslate,
  ): Promise<
    import("./website/product-languages.js").WebsiteProductTranslationBatch
  >;
  translateWebsiteCategory(
    request: import("./website/product-languages.js").WebsiteCategoryTranslate,
  ): Promise<import("./website/product-languages.js").WebsiteCategoryNames>;
  onWebsiteNewsProgress(
    callback: (
      progress: import("./website/news.js").WebsiteNewsProgress,
    ) => void,
  ): () => void;
  illustrateWebsiteNews(
    request: import("./website/news.js").WebsiteNewsIllustrate,
  ): Promise<string>;
  uploadWebsiteNewsImage(dataUrl: string): Promise<string>;
  getSubscriptionThanks(): Promise<
    import("./website/subscription-thanks.js").SubscriptionThanksStatus
  >;
  saveSubscriptionThanks(
    config: import("./website/subscription-thanks.js").SubscriptionThanksConfig,
  ): Promise<
    import("./website/subscription-thanks.js").SubscriptionThanksStatus
  >;
  onSubscriptionThanks(
    callback: (
      status: import("./website/subscription-thanks.js").SubscriptionThanksStatus,
    ) => void,
  ): () => void;
  suggestWebsiteReply(
    request: import("./website/reply-assistant.js").WebsiteReplyRequest,
  ): Promise<import("./website/reply-assistant.js").WebsiteReplySuggestion>;
  suggestWebsiteChat(
    request: import("./website/reply-assistant.js").WebsiteChatSuggestionRequest,
  ): Promise<string>;
  identifyWebsiteChatRegions(samples: string[]): Promise<(string | null)[]>;
  websiteInquiries(
    action: import("./website/inquiries.js").WebsiteInquiriesRequest,
  ): Promise<import("./website/inquiries.js").WebsiteInquiriesResult>;
  getAppUpdate(): Promise<import("./app-update.js").AppUpdateState>;
  appUpdateAction(
    action: import("./app-update.js").AppUpdateAction,
  ): Promise<import("./app-update.js").AppUpdateState>;
  onAppUpdate(
    callback: (state: import("./app-update.js").AppUpdateState) => void,
  ): () => void;
  setWindowCloseGuard?(enabled: boolean): Promise<void>;
  closeWindow?(): Promise<void>;
  onWindowClose?(callback: () => void): () => void;
  getStateDelta?(
    version: number,
  ): Promise<import("./state-delta.js").StateDelta>;
  searchMail(
    request: import("./mail/search.js").MailSearch,
    context: string,
  ): Promise<import("./mail/search.js").MailSearchResult>;
  workspace(
    request: import("./workspace-api.js").WorkspaceRequest,
  ): Promise<import("./workspace-api.js").WorkspaceResult>;
  getMailDrafts(): Promise<import("./mail/outgoing.js").MailDraft[]>;
  mailDraftAction(
    action: import("./mail/outgoing.js").MailDraftAction,
  ): Promise<import("./mail/outgoing.js").MailDraft>;
  readCustomerReply(request: {
    customerId: string;
    account: string;
    messageId: string;
  }): Promise<import("./mail/gmail.js").InboxMessage>;
  linkCustomerMail(request: {
    customerId: string;
    account: string;
    messageId: string;
  }): Promise<void>;
  readTimelineSent(request: {
    customerId: string;
    sendRecordId: string;
  }): Promise<string>;
  getGmail(): Promise<import("./mail/gmail.js").GmailStatus>;
  /** Import or manually save Google OAuth client / Pub/Sub / unified bundle credentials locally. */
  googleCredential(
    kind: "bundle" | "oauth" | "pubsub",
    text?: string,
  ): Promise<{
    canceled: boolean;
    imported?: { oauth: boolean; pubsub: boolean };
    status?: import("./mail/gmail.js").GmailStatus;
  }>;
  getMailbox(): Promise<import("./mail/gmail.js").MailboxSnapshot>;
  syncMailbox(): Promise<import("./mail/gmail.js").MailboxSnapshot>;
  loadMoreMail(): Promise<import("./mail/gmail.js").MailboxSnapshot>;
  /** Sender hostname -> cached data URL, resolved by the main process only. */
  senderIcons(domains: string[]): Promise<Record<string, string | null>>;
  dismissNewMail(): Promise<void>;
  gmailSetUnread(
    id: string,
    unread: boolean,
    context: string,
  ): Promise<{ id: string; unread: boolean }>;
  gmailSetUnreadMany(
    ids: string[],
    unread: boolean,
    context: string,
  ): Promise<{ ids: string[]; unread: boolean }>;
  onMailbox(
    callback: (snapshot: import("./mail/gmail.js").MailboxSnapshot) => void,
  ): () => void;
  onMailboxOpen(callback: () => void): () => void;
  gmailAction(action: import("./mail/gmail.js").GmailAction): Promise<void>;
  gmailInbox(): Promise<import("./mail/gmail.js").InboxMessage[]>;
  getCachedSentMail(): Promise<import("./mail/gmail.js").InboxMessage[]>;
  gmailSent(): Promise<import("./mail/gmail.js").InboxMessage[]>;
  gmailRead(
    id: string,
    context: string,
  ): Promise<import("./mail/gmail.js").InboxMessage>;
  gmailDeleteMany(ids: string[], context: string): Promise<{ ids: string[] }>;
  getAuth(): Promise<import("./auth.js").AuthSnapshot>;
  getProviderBalance(
    providerId: string,
    refresh?: boolean,
  ): Promise<import("./provider-balance.js").ProviderBalance>;
  authAction(action: import("./auth.js").AuthAction): Promise<void>;
  onAuth(callback: (flow: import("./auth.js").LoginFlow) => void): () => void;
  setWindowModal(active: boolean): Promise<void>;
  getState(): Promise<AppState>;
  getMailQueue(): Promise<import("./mail/queue.js").MailQueueStatus>;
  getSenderAccounts(): Promise<SenderAccount[]>;
  startLeadDiscovery(
    request: import("./customers/lead-jobs.js").LeadRequest,
  ): Promise<import("./customers/lead-jobs.js").LeadJob>;
  getLeadJob(): Promise<import("./customers/lead-jobs.js").LeadJob | undefined>;
  cancelLeadDiscovery(jobId: string): Promise<void>;
  onLeadJob(
    callback: (job: import("./customers/lead-jobs.js").LeadJob) => void,
  ): () => void;
  leadSearchStatus(): Promise<{
    configured: boolean;
    provider: string;
    model: string;
    label: string;
  }>;
  getCachedProductCatalog(): Promise<
    Awaited<ReturnType<Bridge["getProductCatalog"]>> | undefined
  >;
  getProductCatalog(): Promise<
    import("./website/product-catalog.js").ProductCatalog
  >;
  command(command: Command): Promise<void>;
  generate(
    ids: string[],
    templateIds?: string[],
    targetLanguage?: import("./content-languages.js").ContentLanguage,
    extraFields?: string[],
  ): Promise<void | "queued">;
  translateDraft(
    customerId: string,
    version: number,
  ): Promise<DraftTranslation>;
  translateReply(
    subject: string,
    body: string,
    targetLanguage?: import("./content-languages.js").ContentLanguage,
    htmlBody?: string,
  ): Promise<{ subject: string; body: string; htmlBody?: string }>;
  getGenerationProgress(): Promise<
    import("./composer/generation-progress.js").GenerationProgress | undefined
  >;
  onGenerationProgress(
    callback: (
      progress: import("./composer/generation-progress.js").GenerationProgress,
    ) => void,
  ): () => void;
  analyzeImport(rows: Record<string, string>[]): Promise<ImportAnalysis>;
  recognizeTemplateImage(request: {
    dataUrl: string;
  }): Promise<import("./composer/template-image.js").TemplateRecognition>;
  selectCustomerImportFile(): Promise<{ path: string; imported: number }>;
  testMail(): Promise<{ route: string; elapsedMs: number }>;
  onChange(callback: () => void): () => void;
}
