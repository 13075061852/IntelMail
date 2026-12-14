import { useEffect, useState } from "react";
import { api, isDesktop } from "../bridge";

type Tone = "blue" | "teal" | "violet" | "amber" | "rose" | "slate";

const tones: Tone[] = ["blue", "teal", "violet", "amber", "rose", "slate"];

/** Letter marks used until (or instead of) a site icon is available. */
const brands: [string, { label: string; tone: Tone }][] = [
  ["google.com", { label: "G", tone: "blue" }],
  ["gmail.com", { label: "G", tone: "blue" }],
  ["googlemail.com", { label: "G", tone: "blue" }],
  ["youtube.com", { label: "Y", tone: "rose" }],
  ["openai.com", { label: "AI", tone: "slate" }],
  ["chatgpt.com", { label: "AI", tone: "slate" }],
  ["anthropic.com", { label: "A", tone: "amber" }],
  ["linkedin.com", { label: "in", tone: "blue" }],
  ["github.com", { label: "GH", tone: "slate" }],
  ["microsoft.com", { label: "M", tone: "blue" }],
  ["office365.com", { label: "M", tone: "blue" }],
  ["outlook.com", { label: "O", tone: "blue" }],
  ["apple.com", { label: "A", tone: "slate" }],
  ["icloud.com", { label: "i", tone: "slate" }],
  ["amazon.com", { label: "a", tone: "amber" }],
  ["stripe.com", { label: "S", tone: "violet" }],
  ["notion.so", { label: "N", tone: "slate" }],
  ["figma.com", { label: "F", tone: "rose" }],
  ["vercel.com", { label: "V", tone: "slate" }],
  ["x.com", { label: "X", tone: "slate" }],
  ["twitter.com", { label: "X", tone: "slate" }],
  ["meta.com", { label: "M", tone: "blue" }],
  ["facebook.com", { label: "f", tone: "blue" }],
  ["slack.com", { label: "S", tone: "violet" }],
  ["zoom.us", { label: "Z", tone: "teal" }],
  ["paypal.com", { label: "P", tone: "blue" }],
  ["deepseek.com", { label: "D", tone: "teal" }],
  ["aliyun.com", { label: "A", tone: "amber" }],
  ["aliyun-inc.com", { label: "A", tone: "amber" }],
  ["qq.com", { label: "Q", tone: "blue" }],
  ["163.com", { label: "163", tone: "rose" }],
  ["126.com", { label: "126", tone: "rose" }],
];

function addressOf(from: string) {
  const bracketed = /<([^<>]+)>/.exec(from)?.[1];
  if (bracketed) return bracketed.trim().toLowerCase();
  const bare = /[^\s<>"',;]+@[^\s<>"',;]+/.exec(from);
  return (bare?.[0] || "").trim().toLowerCase();
}

function nameOf(from: string) {
  return from
    .replace(/<[^<>]*>/g, " ")
    .replace(/["']/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function toneFor(seed: string): Tone {
  let hash = 7;
  for (const char of seed) hash = (hash * 31 + char.codePointAt(0)!) % 9973;
  return tones[hash % tones.length];
}

export function senderDomain(from: string) {
  const address = addressOf(from);
  const domain = address.includes("@") ? address.split("@").at(-1)! : "";
  return /^[a-z0-9.-]{3,253}$/.test(domain) ? domain : "";
}

export function senderBadge(from: string) {
  const address = addressOf(from);
  const domain = senderDomain(from);
  const brand = brands.find(
    ([host]) => domain === host || domain.endsWith("." + host),
  )?.[1];
  if (brand) return brand;
  const text = nameOf(from) || address.split("@")[0] || domain;
  const initial = /[\p{L}\p{N}]/u.exec(text)?.[0];
  return {
    label: (initial || "?").toUpperCase(),
    tone: toneFor(address || text),
  };
}

/* One IPC round trip per batch of sender domains; results stay in memory. */
const icons = new Map<string, string | null>();
const waiting = new Map<string, () => void>();
let queue = new Set<string>();
let flush: ReturnType<typeof setTimeout> | undefined;

function settle(domains: string[], result: Record<string, string | null>) {
  for (const domain of domains) {
    icons.set(domain, result[domain] ?? null);
    waiting.get(domain)?.();
    waiting.delete(domain);
  }
}

function enqueue(domain: string) {
  queue.add(domain);
  if (flush) return;
  flush = setTimeout(() => {
    flush = undefined;
    const domains = [...queue].filter((value) => !icons.has(value));
    queue = new Set();
    if (!domains.length) return;
    void api
      .senderIcons(domains)
      .then((result) => settle(domains, result || {}))
      .catch(() => settle(domains, {}));
  }, 40);
}

function useSenderIcon(domain: string) {
  const [icon, setIcon] = useState<string | null>(
    () => (domain && icons.get(domain)) || null,
  );
  useEffect(() => {
    if (!domain || !isDesktop) {
      setIcon(null);
      return;
    }
    if (icons.has(domain)) {
      setIcon(icons.get(domain) || null);
      return;
    }
    let live = true;
    waiting.set(domain, () => {
      if (live) setIcon(icons.get(domain) || null);
    });
    enqueue(domain);
    return () => {
      live = false;
      waiting.delete(domain);
    };
  }, [domain]);
  return icon;
}

export function SenderBadge({ from }: { from: string }) {
  const domain = senderDomain(from);
  const icon = useSenderIcon(domain);
  const badge = senderBadge(from);
  return (
    <span
      className={`gmail-row-avatar ${icon ? "has-icon" : ""}`}
      data-tone={badge.tone}
      aria-hidden="true"
    >
      {icon ? <img src={icon} alt="" loading="lazy" /> : badge.label}
    </span>
  );
}
