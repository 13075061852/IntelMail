import { appendFile, mkdir, readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";

export type LogLevel = "info" | "warn" | "error";

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const KEEP_DAYS = 14;

const REDACT_PATTERNS: [RegExp, string][] = [
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    "[REDACTED_PRIVATE_KEY]",
  ],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]"],
  [/\b(?:sk|GOCSPX|ya29|1\/\/)[A-Za-z0-9._-]{10,}\b/g, "[REDACTED_TOKEN]"],
];

export function redactLogText(value: string): string {
  let out = value;
  for (const [pattern, replacement] of REDACT_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function serializeDetail(detail: unknown): string | undefined {
  if (detail === undefined) return undefined;
  if (detail instanceof Error) {
    return redactLogText(detail.stack || `${detail.name}: ${detail.message}`);
  }
  if (typeof detail === "string") return redactLogText(detail);
  try {
    return redactLogText(JSON.stringify(detail));
  } catch {
    return redactLogText(String(detail));
  }
}

export class AppLogger {
  private readonly dir: string;
  private ready = false;
  private queue: Promise<void> = Promise.resolve();
  private lastPruneDay = "";

  constructor(userDataDir: string) {
    this.dir = join(userDataDir, "logs");
  }

  info(scope: string, message: string, detail?: unknown) {
    this.write("info", scope, message, detail);
  }

  warn(scope: string, message: string, detail?: unknown) {
    this.write("warn", scope, message, detail);
  }

  error(scope: string, message: string, detail?: unknown) {
    this.write("error", scope, message, detail);
  }

  flush(): Promise<void> {
    return this.queue;
  }

  private write(
    level: LogLevel,
    scope: string,
    message: string,
    detail?: unknown,
  ) {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const entry = {
      at: now.toISOString(),
      level,
      scope,
      message: redactLogText(message),
      ...(detail !== undefined ? { detail: serializeDetail(detail) } : {}),
    };
    const line = JSON.stringify(entry) + "\n";
    this.queue = this.queue
      .then(async () => {
        if (!this.ready) {
          await mkdir(this.dir, { recursive: true });
          this.ready = true;
        }
        const file = join(this.dir, `app-${day}.log`);
        try {
          const info = await stat(file);
          if (info.size >= MAX_FILE_BYTES) return;
        } catch {
          // File does not exist yet.
        }
        await appendFile(file, line, "utf8");
        if (this.lastPruneDay !== day) {
          this.lastPruneDay = day;
          await this.pruneOldLogs(now.getTime());
        }
      })
      .catch(() => {
        // Logging must never crash the desktop application.
      });
  }

  private async pruneOldLogs(nowMs: number) {
    const cutoff = nowMs - KEEP_DAYS * 24 * 60 * 60 * 1000;
    const entries = await readdir(this.dir).catch(() => []);
    for (const name of entries) {
      const match = /^app-(\d{4}-\d{2}-\d{2})\.log$/.exec(name);
      if (!match) continue;
      const dateMs = Date.parse(`${match[1]}T00:00:00Z`);
      if (Number.isFinite(dateMs) && dateMs < cutoff) {
        await unlink(join(this.dir, name)).catch(() => {});
      }
    }
  }
}
