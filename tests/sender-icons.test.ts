import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SenderIcons, iconDomain } from "../electron/mailbox/sender-icons";

const png = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

function response(body: BodyInit | null, ok = true, type = "image/png") {
  return {
    ok,
    headers: new Headers({ "content-type": type }),
    arrayBuffer: async () => {
      if (typeof body === "string")
        return new TextEncoder().encode(body).buffer;
      return (body as Uint8Array).buffer;
    },
  } as unknown as Response;
}

async function fixture(fetcher: typeof fetch) {
  const directory = await mkdtemp(join(tmpdir(), "intelmail-icons-test-"));
  return {
    directory,
    icons: new SenderIcons(directory, fetcher),
    cleanup: () => rm(directory, { recursive: true, force: true }),
  };
}

test("only public hostnames ever leave the app", () => {
  assert.equal(iconDomain(" Accounts.Google.com "), "accounts.google.com");
  assert.equal(iconDomain("example.co.uk"), "example.co.uk");
  for (const value of [
    "",
    "127.0.0.1",
    "192.168.1.10",
    "localhost",
    "printer.local",
    "host.internal",
    "box.localdomain",
    "http://example.com/favicon.ico",
    "user@example.com",
    "example",
    "a..b",
    "-bad.com",
  ])
    assert.equal(iconDomain(value), undefined, value);
});

test("sender icons are fetched once, cached on disk, and served offline afterwards", async () => {
  const calls: string[] = [];
  const fetchIcon = async (url: string) => {
    calls.push(url);
    return response(png);
  };
  const first = await fixture(fetchIcon as unknown as typeof fetch);
  try {
    const icons = await first.icons.list(["example.com", "example.com"]);
    assert.match(icons["example.com"]!, /^data:image\/png;base64,/);
    assert.deepEqual(calls.sort(), [
      "https://example.com/favicon.ico",
      "https://www.example.com/favicon.ico",
    ]);
    await first.icons.list(["example.com"]);
    assert.equal(calls.length, 2);
    // A fresh process (restart) reuses the on-disk copy.
    const restarted = new SenderIcons(
      first.directory,
      fetchIcon as unknown as typeof fetch,
    );
    const again = await restarted.list(["example.com"]);
    assert.equal(again["example.com"], icons["example.com"]);
    assert.equal(calls.length, 2);
    assert.deepEqual((await readdir(first.directory)).length, 1);
  } finally {
    await first.cleanup();
  }
});

test("non-image or missing icons fall back to letters and are not retried in a burst", async () => {
  const calls: string[] = [];
  const fetchIcon = async (url: string) => {
    calls.push(url);
    return url.includes("empty")
      ? response(null, false)
      : response("<html>not an icon</html>", true, "text/html");
  };
  const f = await fixture(fetchIcon as unknown as typeof fetch);
  try {
    const icons = await f.icons.list(["empty.example.com", "html.example.com"]);
    assert.equal(icons["empty.example.com"], null);
    assert.equal(icons["html.example.com"], null);
    await f.icons.list(["empty.example.com", "html.example.com"]);
    assert.equal(calls.length, 4);
    assert.deepEqual(await readdir(f.directory).catch(() => []), []);
  } finally {
    await f.cleanup();
  }
});

test("oversized payloads and private hosts never get cached or stored", async () => {
  let calls = 0;
  const fetchIcon = async () => {
    calls++;
    return response(new Uint8Array(200_001));
  };
  const f = await fixture(fetchIcon as unknown as typeof fetch);
  try {
    const icons = await f.icons.list([
      "big.example.com",
      "localhost",
      "10.0.0.2",
    ]);
    assert.equal(icons["big.example.com"], null);
    assert.equal(calls, 2);
    assert.equal(icons["localhost"], undefined);
    assert.equal(icons["10.0.0.2"], undefined);
  } finally {
    await f.cleanup();
  }
});

test("a throwing network never breaks the mail list", async () => {
  const f = await fixture((async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch);
  try {
    const icons = await f.icons.list(["offline.example.com"]);
    assert.equal(icons["offline.example.com"], null);
  } finally {
    await f.cleanup();
  }
});
