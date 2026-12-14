import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream, lstatSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const slash = (path: string) => path.replaceAll("\\", "/");

/** Read only the 7z archive embedded in the Windows installer. NSIS code and
 * the uninstaller sit outside it. Never run the installer or extract to disk. */
export function payloadFiles(root: string, listing: string) {
  assert.ok(lstatSync(root).isDirectory(), "缺少目录版应用");
  const files = new Map<string, string>();
  for (const entry of readdirSync(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isDirectory()) continue;
    assert.ok(entry.isFile(), "目录版包含链接或非常规文件");
    const file = join(entry.parentPath, entry.name);
    files.set(slash(relative(root, file)), file);
  }
  const table = listing.replaceAll("\r", "").split("\n----------\n")[1];
  assert.ok(table, "无法解析安装包应用文件清单");
  const rows = [];
  for (const group of table.split(/\n\n+/)) {
    if (!group.startsWith("Path = ")) continue;
    if (/^Attributes = D/m.test(group)) continue;
    const name = slash(group.split("\n", 1)[0].slice(7));
    const file = files.get(name);
    assert.ok(file, "安装包存在多余或重复文件 " + name);
    const size = Number(/^Size = (\d+)$/m.exec(group)?.[1]);
    assert.equal(size, lstatSync(file).size, "安装包文件大小不符 " + name);
    files.delete(name);
    rows.push({ file, size, name });
  }
  assert.ok(
    rows.length && !files.size,
    "安装包缺少应用文件 " + Array.from(files.keys()).slice(0, 3).join(", "),
  );
  return rows;
}

async function fileDigest(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/** 7za writes the files in listing order. Stream across block boundaries so
 * comparing large ASAR and EXE files does not require another full-size copy. */
export async function comparePayload(
  files: ReturnType<typeof payloadFiles>,
  stream: AsyncIterable<Buffer>,
) {
  const nonempty = files.filter((row) => row.size > 0);
  let index = 0,
    offset = 0,
    total = 0,
    hash = createHash("sha256");
  for await (const chunk of stream) {
    let cursor = 0;
    while (cursor < chunk.length) {
      const row = nonempty[index];
      assert.ok(row, "安装包解压后的数据超出文件清单");
      const length = Math.min(row.size - offset, chunk.length - cursor);
      hash.update(chunk.subarray(cursor, cursor + length));
      cursor += length;
      offset += length;
      total += length;
      if (offset === row.size) {
        assert.equal(
          hash.digest("hex"),
          await fileDigest(row.file),
          "安装包文件内容不符 " + row.name,
        );
        hash = createHash("sha256");
        index++;
        offset = 0;
      }
    }
  }
  assert.equal(index, nonempty.length, "安装包的应用数据不完整");
  return total;
}

export async function verifyInstaller(folder: string, installer: string) {
  // Resolve the same checksummed 7-Zip toolchain used by the pinned builder.
  const { getPath7za } = await import("app-builder-lib/out/toolsets/7zip.js");
  const tool = await getPath7za();
  const path = resolve(installer);
  assert.ok(lstatSync(path).isFile(), "安装包必须是常规文件");
  const listing = execFileSync(tool, ["l", "-t7z", "-slt", "-sccUTF-8", path], {
    windowsHide: true,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  const files = payloadFiles(resolve(folder, "win-unpacked"), listing);
  const child = spawn(tool, ["x", "-t7z", "-so", "-bd", "-y", path], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const done = once(child, "close");
  try {
    const [size, [exitCode]] = await Promise.all([
      comparePayload(files, child.stdout),
      done,
    ]);
    assert.equal(exitCode, 0, "读取安装包失败");
    console.log(`核对安装包应用内容通过，${files.length} 个文件，${size} 字节`);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await done.catch(() => {});
  }
}
