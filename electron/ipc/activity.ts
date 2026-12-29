// Read-only refreshes should not make backup restore or an update impossible.
// Work that may persist after an await must finish before a workspace switch.
const protectedWrites = new Set([
  "auth:action",
  "gmail:credential",
  "gmail:action",
  "gmail:set-unread",
  "gmail:set-unread-many",
  "gmail:delete-many",
  "mail:customer-link",
  "mail:draft-action",
  "customer-import:select",
  "leads:start",
  "website:subscription-thanks-save",
  "mail:test",
  "website:upload-news-image",
  "website:illustrate-news",
  "website:write-news",
  "website:translate-news",
  "website:translate-news-batch",
  "website:translate-product",
  "website:translate-category",
  "website:reply-suggestion",
  "website:chat-suggestion",
  "website:chat-regions",
]);
const siteReads = new Set([
  "session",
  "list",
  "subscriptions",
  "analytics",
  "news",
  "read-news-translation",
  "chat-threads",
  "chat-messages",
  "product-catalog",
]);
const tracked = new Set([
  "mail:timeline-sent",
  "mail:customer-reply",
  "workspace",
  "command",
  "generate",
  "template:recognize-image",
  "draft:translate",
  "reply:translate",
  "import:analyze",
]);

export class IpcActivity {
  private pending = 0;
  private changingAccount = false;
  busy() {
    return this.pending > 0;
  }
  /** Called only inside a tracked command or workspace operation. */
  hasOtherWork() {
    return this.pending > 1;
  }

  async run(
    channel: string,
    data: unknown,
    preview: boolean,
    work: () => unknown,
  ) {
    const action =
      typeof data === "object" &&
      data &&
      "type" in data &&
      typeof data.type === "string"
        ? data.type
        : "";
    const write =
      protectedWrites.has(channel) ||
      (channel === "website:inquiries" && !siteReads.has(action));
    if (preview && write)
      throw new Error("请先退出示例空间，再操作真实账户、网站或邮件");
    if (!write && !tracked.has(channel)) return work();
    const changing =
      (channel === "gmail:action" && action !== "cancel") ||
      channel === "gmail:credential" ||
      (channel === "command" &&
        (action === "settings" || action === "mail-account-delete")) ||
      channel === "customer-import:select";
    if (changing && this.changingAccount)
      throw new Error("正在保存设置或切换账号，请稍后重试");
    if (changing) this.changingAccount = true;
    this.pending++;
    try {
      return await work();
    } finally {
      this.pending--;
      if (changing) this.changingAccount = false;
    }
  }
}
