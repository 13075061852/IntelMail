export type GmailMail = {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: Array<{
    filename: string;
    content: string | Buffer;
    contentType: string;
    contentDisposition: "inline";
    cid: string;
  }>;
  messageId: string;
  replyMessageId?: string;
  replyInternetMessageId?: string;
  replyThreadId?: string;
};

export class GmailFailure extends Error {
  responseCode?: number;
  code: string;
  constructor(
    message: string,
    status?: number,
    readonly beforeSubmission = false,
  ) {
    super(message);
    this.code = status === 401 ? "EAUTH" : "EGMAIL";
    // Only explicit 4xx rejections are definitely not sent. Network/5xx are uncertain.
    if (status && status >= 400 && status < 500) this.responseCode = status;
  }
}
