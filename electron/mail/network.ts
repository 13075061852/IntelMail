import nodemailer from "nodemailer";
import * as socks from "socks";
import type { Settings } from "../../shared/domain.js";
export type MailRoute = {
  kind: "direct" | "http" | "https" | "socks4" | "socks5";
  label: string;
  proxyUrl?: string;
};
export type SystemProxyResolver = (url: string) => Promise<string>;

export function parseSystemProxy(value: string): MailRoute {
  // Use Chromium's first route. Never fall back to direct on proxy failure.
  const first = value.split(";")[0]?.trim();
  if (first?.toUpperCase() === "DIRECT")
    return { kind: "direct", label: "系统代理：直连" };
  const match = first?.match(
    /^(PROXY|HTTP|HTTPS|SOCKS|SOCKS4|SOCKS5)\s+(\S+)$/i,
  );
  if (!match || /[\/@?#]/.test(match[2]))
    throw new Error("系统代理格式不受支持，未尝试直连");
  const names = {
    PROXY: "http",
    HTTP: "http",
    HTTPS: "https",
    SOCKS: "socks4",
    SOCKS4: "socks4",
    SOCKS5: "socks5",
  } as const;
  const kind = names[match[1].toUpperCase() as keyof typeof names];
  const url = new URL(`${kind}://${match[2]}`);
  const suppliedPort = match[2].match(/:(\d+)$/)?.[1];
  if (
    !suppliedPort ||
    Number(suppliedPort) < 1 ||
    Number(suppliedPort) > 65535 ||
    !url.hostname ||
    url.username ||
    url.password
  )
    throw new Error("系统代理地址或端口无效，未尝试直连");
  return {
    kind,
    proxyUrl: url.href,
    label: `系统代理：${kind.toUpperCase()} ${url.host}`,
  };
}
export async function resolveMailRoute(
  settings: Pick<Settings, "smtpHost" | "smtpPort">,
  resolver: SystemProxyResolver,
): Promise<MailRoute> {
  // Mail protocols use raw TCP. Ask Chromium for the HTTPS/CONNECT route to
  // the same host and port, including system PAC rules and bypass lists.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      resolver(`https://${settings.smtpHost}:${settings.smtpPort}/`),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("读取系统代理超时，未尝试直连")),
          6000,
        );
      }),
    ]);
    return parseSystemProxy(result);
  } catch (error) {
    throw new Error(
      error instanceof Error && /系统代理/.test(error.message)
        ? error.message
        : "读取系统代理失败，未尝试直连",
    );
  } finally {
    clearTimeout(timer);
  }
}
export function createMailTransport(
  settings: Pick<Settings, "smtpHost" | "smtpPort" | "smtpSecure">,
  route: MailRoute,
  auth?: { user: string; pass: string },
  mode: "send" | "test" = "send",
) {
  const transport = nodemailer.createTransport({
    host: settings.smtpHost,
    port: settings.smtpPort,
    secure: settings.smtpSecure,
    requireTLS: !settings.smtpSecure,
    auth,
    // A configured account must actually authenticate before verify() succeeds.
    // Otherwise Nodemailer can report success if the server omits AUTH.
    forceAuth: !!auth,
    proxy: route.proxyUrl,
    tls: { servername: settings.smtpHost, rejectUnauthorized: true },
    connectionTimeout: mode === "test" ? 15000 : 20000,
    greetingTimeout: mode === "test" ? 10000 : 20000,
    socketTimeout: mode === "test" ? 15000 : 60000,
    dnsTimeout: 10000,
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
  });
  if (route.kind === "socks4" || route.kind === "socks5")
    transport.set("proxy_socks_module", socks);
  return transport;
}
export function describeMailError(error: unknown, route: MailRoute): string {
  const e = error as { code?: string; command?: string; message?: string };
  const code = /^[A-Z0-9_]{1,50}$/.test(e?.code ?? "") ? e.code! : "UNKNOWN";
  const command = /^[A-Z0-9 _-]{1,30}$/.test(e?.command ?? "")
    ? e.command
    : undefined;
  let reason: string;
  if (code === "EAUTH" || command?.startsWith("AUTH"))
    reason = "邮箱认证未通过，请检查账号与应用专用密码";
  else if (code === "EPROXY") reason = "代理隧道建立失败，尚未完成邮箱认证";
  else if (["ENOTFOUND", "EAI_AGAIN", "EDNS"].includes(code))
    reason = "域名解析失败";
  else if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code))
    reason = "TLS 证书校验失败，连接已中止";
  else if (
    command === "STARTTLS" ||
    code === "ETLS" ||
    /TLS|SSL|secure/i.test(e?.message ?? "")
  )
    reason = "TLS 握手未完成，尚未验证授权码";
  else if (code === "ETIMEDOUT")
    reason = /Greeting/i.test(e?.message ?? "")
      ? "等待 SMTP 欢迎消息超时"
      : "连接邮件服务器超时";
  else if (code === "ECONNREFUSED") reason = "连接被拒绝";
  else if (
    command === "CONN" &&
    ["ECONNECTION", "ECONNRESET", "ESOCKET"].includes(code)
  )
    reason = "SMTP 会话建立前连接断开，尚未验证授权码";
  else reason = "邮件连接中断，未完成连接测试";
  return `${route.label}；${reason}（${code}${command ? ` / ${command}` : ""}）`;
}
