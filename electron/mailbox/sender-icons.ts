import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const maxBytes = 200_000;
const timeoutMs = 6000;
const failureTtl = 12 * 60 * 60 * 1000;
const blockedHosts =
  /(^|\.)(local|localhost|localdomain|internal|lan|home|arpa)$/i;
const domainPattern =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** A sender hostname worth an icon request: public, DNS-style, no IPs. */
export function iconDomain(value: string): string | undefined {
  const domain = value.trim().toLowerCase().replace(/\.$/, "");
  if (
    !domain ||
    domain.length > 253 ||
    /^\d+(?:\.\d+){3}$/.test(domain) ||
    domain.includes(":") ||
    blockedHosts.test(domain) ||
    !domainPattern.test(domain)
  )
    return undefined;
  return domain;
}

function sniffType(body: Uint8Array, header: string | null) {
  const ascii = (start: number, end: number) =>
    String.fromCharCode(...body.subarray(start, end));
  if (body[0] === 0 && body[1] === 0 && body[2] === 1 && body[3] === 0)
    return "image/x-icon";
  if (
    body[0] === 0x89 &&
    ascii(1, 4) === "PNG" &&
    body[4] === 0x0d &&
    body[5] === 0x0a
  )
    return "image/png";
  if (ascii(0, 3) === "GIF") return "image/gif";
  if (body[0] === 0xff && body[1] === 0xd8) return "image/jpeg";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (body[0] === 0x3c && /svg/i.test(ascii(0, Math.min(body.length, 400))))
    return "image/svg+xml";
  const declared = (header || "").split(";")[0].trim().toLowerCase();
  return declared.startsWith("image/") ? declared : undefined;
}

/**
 * Sender favicons fetched once per domain by the main process and cached on
 * disk. Mail bodies never load remote resources; only the hostname is used and
 * the result becomes a local data URL the renderer can display offline.
 */
export class SenderIcons {
  private memory = new Map<string, string | null>();
  private failedAt = new Map<string, number>();
  private flight = new Map<string, Promise<string | null>>();
  private active = 0;
  private waiting: (() => void)[] = [];
  constructor(
    private directory: string,
    private fetcher: typeof fetch = fetch,
  ) {}
  private file(domain: string) {
    return join(
      this.directory,
      `${createHash("sha1").update(domain).digest("hex").slice(0, 32)}.txt`,
    );
  }
  private async limit<T>(work: () => Promise<T>): Promise<T> {
    if (this.active >= 2)
      await new Promise<void>((done) => this.waiting.push(done));
    this.active++;
    try {
      return await work();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
  private async cached(domain: string) {
    try {
      const value = await readFile(this.file(domain), "utf8");
      return value.startsWith("data:image/") ? value : null;
    } catch {
      return null;
    }
  }
  private async request(host: string): Promise<string | null> {
    try {
      const response = await this.fetcher(`https://${host}/favicon.ico`, {
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: "image/*" },
      });
      if (!response.ok) return null;
      const buffer = new Uint8Array(await response.arrayBuffer());
      if (!buffer.length || buffer.length > maxBytes) return null;
      const type = sniffType(buffer, response.headers.get("content-type"));
      if (!type) return null;
      return `data:${type};base64,${Buffer.from(buffer).toString("base64")}`;
    } catch {
      return null;
    }
  }
  /** Some hosts only serve the icon from their www alias (e.g. linkedin.com). */
  private async fetchIcon(domain: string): Promise<string | null> {
    const hosts = domain.startsWith("www.")
      ? [domain]
      : [domain, `www.${domain}`];
    const found = await Promise.all(hosts.map((host) => this.request(host)));
    return found.find((icon): icon is string => !!icon) ?? null;
  }
  private load(domain: string): Promise<string | null> {
    const existing = this.flight.get(domain);
    if (existing) return existing;
    const work = this.limit(async () => {
      const stored = await this.cached(domain);
      if (stored) return stored;
      let icon: string | null = null;
      try {
        icon = await this.fetchIcon(domain);
      } catch {
        icon = null;
      }
      if (icon) {
        try {
          await mkdir(this.directory, { recursive: true });
          await writeFile(this.file(domain), icon, "utf8");
        } catch {
          /* A read-only profile still gets the icon for this session. */
        }
      } else this.failedAt.set(domain, Date.now());
      return icon;
    }).finally(() => this.flight.delete(domain));
    this.flight.set(domain, work);
    return work;
  }
  /** Batched lookup: unknown domains are resolved in parallel, never message content. */
  async list(values: string[]): Promise<Record<string, string | null>> {
    const result: Record<string, string | null> = {};
    const domains = [
      ...new Set(
        values.map(iconDomain).filter((value): value is string => !!value),
      ),
    ].slice(0, 40);
    await Promise.all(
      domains.map(async (domain) => {
        const known = this.memory.get(domain);
        if (known !== undefined) {
          result[domain] = known;
          return;
        }
        const failed = this.failedAt.get(domain);
        if (failed && Date.now() - failed < failureTtl) {
          result[domain] = null;
          return;
        }
        const icon = await this.load(domain);
        this.memory.set(domain, icon);
        result[domain] = icon;
      }),
    );
    return result;
  }
}
