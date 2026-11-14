import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import type { Duplex } from "node:stream";
import { Mailer } from "../electron/mailer";
import { emptyState } from "../shared/domain";
import type { Store } from "../electron/store";
import {
  parseSystemProxy,
  resolveMailRoute,
  createMailTransport,
  describeMailError,
} from "../electron/mail-network";

test("mail test prevents concurrent attempts and releases the lock after route resolution failure", async () => {
  const state = emptyState();
  state.settings = {
    ...state.settings,
    smtpHost: "smtp.example.invalid",
    smtpUser: "test@example.invalid",
  };
  let rejectRoute!: (error: Error) => void;
  const pendingRoute = new Promise<string>((_resolve, reject) => {
    rejectRoute = reject;
  });
  const store = {
    get: () => state,
    secret: () => "test-only-not-real",
  } as unknown as Store;
  const mailer = new Mailer(store, () => pendingRoute);
  const first = mailer.test();
  await assert.rejects(() => mailer.test(), /已有邮箱连接测试/);
  const failed = assert.rejects(first, /读取系统代理失败，未尝试直连/);
  rejectRoute(new Error("private diagnostic data"));
  await failed;
  await assert.rejects(() => mailer.test(), /读取系统代理失败，未尝试直连/);
});
test("system proxy respects DIRECT and uses the first configured route without fallback", () => {
  assert.equal(parseSystemProxy("DIRECT; PROXY 127.0.0.1:7890").kind, "direct");
  assert.equal(
    parseSystemProxy("PROXY 127.0.0.1:17890; DIRECT").proxyUrl,
    "http://127.0.0.1:17890/",
  );
  assert.equal(parseSystemProxy("HTTPS proxy.example:443").kind, "https");
  assert.equal(parseSystemProxy("PROXY proxy.example:80").kind, "http");
  assert.equal(parseSystemProxy("SOCKS5 [::1]:1080; DIRECT").kind, "socks5");
  assert.equal(parseSystemProxy("SOCKS 127.0.0.1:1080").kind, "socks4");
  assert.throws(() => parseSystemProxy("UNKNOWN proxy:80; DIRECT"));
  assert.throws(() => parseSystemProxy("PROXY user:password@proxy.example:80"));
  assert.throws(() => parseSystemProxy("PROXY proxy.example:70000"));
});
test("SMTP asks for the same host and port via Chromium CONNECT proxy resolution", async () => {
  let requested = "";
  const route = await resolveMailRoute(
    { smtpHost: "smtp.gmail.com", smtpPort: 465 },
    async (url) => {
      requested = url;
      return "PROXY 127.0.0.1:17890";
    },
  );
  assert.equal(requested, "https://smtp.gmail.com:465/");
  assert.equal(route.kind, "http");
  await assert.rejects(
    () =>
      resolveMailRoute(
        { smtpHost: "smtp.gmail.com", smtpPort: 465 },
        async () => {
          throw new Error("internal details");
        },
      ),
    /读取系统代理失败，未尝试直连/,
  );
});
test("HTTP CONNECT reaches the proxy, preserves the SMTP hostname and does not expose auth before TLS", async () => {
  const proxy = createServer();
  const sockets = new Set<Duplex>();
  let target = "";
  let bytes = Buffer.alloc(0);
  proxy.on("connect", (request, socket) => {
    target = request.url ?? "";
    sockets.add(socket);
    socket.on("error", () => {});
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    socket.once("data", (chunk) => {
      bytes = Buffer.concat([bytes, chunk]);
      socket.end();
    });
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const port = (proxy.address() as { port: number }).port;
  const transport = createMailTransport(
    { smtpHost: "smtp.example.invalid", smtpPort: 465, smtpSecure: true },
    parseSystemProxy(`PROXY 127.0.0.1:${port}`),
    { user: "test@example.com", pass: "never-send-this-password-without-tls" },
  );
  try {
    await assert.rejects(() => transport.verify());
    assert.equal(target, "smtp.example.invalid:465");
    assert.ok(bytes.length > 0);
    assert.equal(bytes[0], 22); // TLS handshake record, not SMTP AUTH.
    assert.equal(
      bytes.includes(Buffer.from("never-send-this-password-without-tls")),
      false,
    );
    assert.equal(bytes.includes(Buffer.from("AUTH")), false);
  } finally {
    transport.close();
    sockets.forEach((socket) => socket.destroy());
    proxy.close();
    await once(proxy, "close");
  }
});
test("coalesced CONNECT + SMTP greeting survives handoff and STARTTLS refusal never sends AUTH", async () => {
  const proxy = createServer();
  const sockets = new Set<Duplex>();
  const commands: string[] = [];
  proxy.on("connect", (_request, socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    // Regression coverage for nodemailer/nodemailer#1684: greeting in the same packet.
    socket.write(
      "HTTP/1.1 200 Connection Established\r\n\r\n220 fixture ESMTP ready\r\n",
    );
    let buffered = "";
    socket.on("data", (chunk) => {
      buffered += chunk.toString("ascii");
      let end: number;
      while ((end = buffered.indexOf("\r\n")) >= 0) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 2);
        commands.push(line);
        if (line.startsWith("EHLO "))
          socket.write(
            "250-fixture\r\n250-STARTTLS\r\n250 AUTH PLAIN LOGIN\r\n",
          );
        else if (line === "STARTTLS")
          socket.write("454 4.7.0 TLS unavailable\r\n");
      }
    });
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const port = (proxy.address() as { port: number }).port;
  const transport = createMailTransport(
    { smtpHost: "smtp.example.invalid", smtpPort: 587, smtpSecure: false },
    parseSystemProxy(`PROXY 127.0.0.1:${port}`),
    { user: "test@example.invalid", pass: "test-only-secret" },
    "test",
  );
  const deadline = setTimeout(
    () => sockets.forEach((socket) => socket.destroy()),
    2500,
  );
  try {
    assert.equal(
      (transport.options as { forceAuth?: boolean }).forceAuth,
      true,
    );
    await assert.rejects(
      () => transport.verify(),
      (error) =>
        /TLS/.test(
          describeMailError(error, parseSystemProxy(`PROXY 127.0.0.1:${port}`)),
        ),
    );
    assert.ok(commands.some((line) => line.startsWith("EHLO ")));
    assert.ok(commands.includes("STARTTLS"));
    assert.ok(!commands.some((line) => line.startsWith("AUTH")));
    assert.ok(!commands.join("\n").includes("test-only-secret"));
  } finally {
    clearTimeout(deadline);
    transport.close();
    sockets.forEach((socket) => socket.destroy());
    proxy.close();
    await once(proxy, "close");
  }
});
test("SOCKS adapters are loaded and errors are stage-aware without reflecting secrets", () => {
  for (const prefix of ["SOCKS4", "SOCKS5"]) {
    const transport = createMailTransport(
      { smtpHost: "smtp.gmail.com", smtpPort: 465, smtpSecure: true },
      parseSystemProxy(`${prefix} 127.0.0.1:1080`),
    );
    assert.ok(transport.get("proxy_socks_module").SocksClient);
    transport.close();
  }
  const route = parseSystemProxy("PROXY 127.0.0.1:17890");
  const authError = describeMailError(
    { code: "EAUTH", command: "AUTH LOGIN", message: "sensitive-auth-data" },
    route,
  );
  assert.ok(authError.includes("系统代理：HTTP"));
  assert.ok(authError.includes("邮箱认证"));
  assert.ok(!authError.includes("sensitive-auth-data"));
  assert.match(
    describeMailError({ code: "ECONNECTION", command: "CONN" }, route),
    /SMTP 会话建立前连接断开，尚未验证授权码/,
  );
  assert.match(
    describeMailError({ code: "ETIMEDOUT", command: "CONN" }, route),
    /超时/,
  );
  assert.match(
    describeMailError(
      { code: "ESOCKET", message: "Client disconnected before secure TLS" },
      route,
    ),
    /TLS 握手/,
  );
});
