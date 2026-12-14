import { GmailFailure } from "./types.js";

export function classifySendFailure(
  error: unknown,
  submitting: boolean,
  smtp: boolean,
) {
  const e = error as
    | (Error & {
        responseCode?: number;
        code?: string;
        command?: string;
        timeoutType?: string;
      })
    | null;
  const code = e?.code ?? "";
  const command = e?.command ?? "";
  const reply = e?.responseCode;
  const explicitRejection =
    !!reply && reply >= 400 && reply < 600 && (smtp || reply !== 408);
  const auth = code === "EAUTH" || (smtp && /^AUTH\b/.test(command));
  const setup =
    smtp &&
    ([
      "EDNS",
      "EPROXY",
      "ETLS",
      "ECONNREFUSED",
      "ENOTFOUND",
      "EAI_AGAIN",
    ].includes(code) ||
      ["EHLO", "HELO", "STARTTLS"].includes(command) ||
      ["CONNECT_TIMEOUT", "GREETING_TIMEOUT", "UPGRADE_TIMEOUT"].includes(
        e?.timeoutType ?? "",
      ));
  const disconnected =
    smtp &&
    ["ECONNECTION", "ECONNRESET", "EPIPE", "ESOCKET", "ETIMEDOUT"].includes(
      code,
    );
  const gmailSetup = error instanceof GmailFailure && error.beforeSubmission;
  const account =
    auth ||
    setup ||
    disconnected ||
    (smtp && reply === 421) ||
    gmailSetup ||
    (error instanceof GmailFailure && error.responseCode === 429);
  // Nodemailer also reports drops after DATA as CONN. A socket error alone cannot prove non-delivery.
  const uncertain =
    submitting &&
    !explicitRejection &&
    !auth &&
    !setup &&
    !gmailSetup &&
    code !== "EENVELOPE";
  const temporaryConnection =
    smtp &&
    (["EPROXY", "EDNS", "EAI_AGAIN", "ECONNREFUSED"].includes(code) ||
      disconnected);
  const temporary =
    (explicitRejection && reply < 500 && (smtp || reply === 429)) ||
    (!auth && !explicitRejection && temporaryConnection);
  const detail = (e?.message || "未知发送错误")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .slice(0, 360);
  const label = auth
    ? "发件账号认证失败"
    : setup || disconnected
      ? "邮件服务器连接异常"
      : account
        ? "发件服务暂时不可用"
        : explicitRejection || code === "EENVELOPE"
          ? "邮件被拒绝"
          : "";
  const reason = label ? `${label} · ${detail}` : detail;
  return { uncertain, account, temporary, reason };
}
