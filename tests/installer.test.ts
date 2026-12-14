import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { comparePayload, payloadFiles } from "../scripts/release/installer.mts";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "intelmail-payload-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "resources"));
  writeFileSync(join(root, "IntelMail.exe"), "app");
  writeFileSync(join(root, "empty"), "");
  writeFileSync(join(root, "resources", "示例 = 1.asar"), "payload");
  const listing = [
    "7z\n----------",
    "Path = resources\nSize = 0\nAttributes = D\n",
    "Path = IntelMail.exe\nSize = 3\nAttributes = A\n",
    "Path = empty\nSize = 0\nAttributes = A\n",
    "Path = resources\\示例 = 1.asar\nSize = 7\nAttributes = A\n",
  ]
    .join("\n")
    .replaceAll("\n", "\r\n");
  return { root, listing };
}
async function* stream(...chunks: string[]) {
  for (const part of chunks) yield Buffer.from(part);
}

test("installer comparison covers file boundaries, empty assets and Unicode paths", async (t) => {
  const { root, listing } = fixture(t);
  const files = payloadFiles(root, listing);
  assert.equal(files.length, 3);
  assert.equal(
    await comparePayload(files, stream("a", "pppa", "yl", "oad")),
    10,
  );
  assert.equal(await comparePayload(files, stream("apppayload")), 10);
  await assert.rejects(comparePayload(files, stream("apppayloaD")), /内容不符/);
  await assert.rejects(comparePayload(files, stream("apppay")), /不完整/);
  await assert.rejects(
    comparePayload(files, stream("apppayload!")),
    /超出文件清单/,
  );
});

test("installer manifest must match the unpacked application before any byte comparison", (t) => {
  const { root, listing } = fixture(t);
  assert.throws(() => payloadFiles(root, "not a listing"), /无法解析/);
  assert.throws(
    () => payloadFiles(root, listing.replace("Size = 3", "Size = 4")),
    /大小不符/,
  );
  assert.throws(
    () => payloadFiles(root, listing.replace("IntelMail.exe", "..\\other.exe")),
    /多余/,
  );
  assert.throws(
    () =>
      payloadFiles(
        root,
        listing.replace("Path = empty", "Path = IntelMail.exe"),
      ),
    /重复/,
  );
  assert.throws(
    () => payloadFiles(root, listing.replace("Path = empty", "No empty")),
    /缺少/,
  );
});
