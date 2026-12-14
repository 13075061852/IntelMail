import { BrowserWindow, nativeImage, net } from "electron";
import { websiteApiOrigin } from "../../shared/website/news.js";
import type { CatalogProduct } from "./product-catalog.js";

export const websiteNewsMaxImageBytes = 20 * 1024 * 1024;
const maxReferenceSize = 1400;
const photoOrigins = new Set([
  websiteApiOrigin,
  "https://www.dawnrisecamp.com",
  "https://dawnrisecamp.com",
]);

async function downloadPhoto(url: URL) {
  const response = await net
    .fetch(url.href, {
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(20_000),
    })
    .catch(() => {
      throw new Error("下载产品原图失败，请检查网络后重试");
    });
  if (!response.ok || !response.body)
    throw new Error(`产品原图下载失败（HTTP ${response.status}）`);
  const chunks: Uint8Array[] = [];
  const reader = response.body.getReader();
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read().catch(() => {
        throw new Error("下载产品原图中断，请重试");
      });
      if (done) break;
      bytes += value.byteLength;
      if (bytes > websiteNewsMaxImageBytes)
        throw new Error("产品原图超过 20 MB，无法用作配图参考");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}

async function decodeWebp(bytes: Buffer): Promise<Buffer> {
  // nativeImage can't decode WebP here. Use Chromium's raster decoder without
  // loading the product URL or exposing the desktop bridge in the decoder.
  const decoder = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, backgroundThrottling: false },
  });
  try {
    await decoder.loadURL("about:blank");
    const jpeg: string = await decoder.webContents
      .executeJavaScript(`(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(bytes.toString("base64"))}), (value) => value.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/webp" }));
      try {
        const canvas = document.createElement("canvas");
        const scale = Math.min(1, ${maxReferenceSize} / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext("2d");
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL("image/jpeg", 0.88);
      } finally {
        bitmap.close();
      }
    })()`);
    const output = Buffer.from(
      jpeg.slice("data:image/jpeg;base64,".length),
      "base64",
    );
    if (output[0] !== 0xff || output[1] !== 0xd8 || output[2] !== 0xff)
      throw new Error("Invalid JPEG");
    return output;
  } catch {
    throw new Error("产品原图为 WebP，但图片内容无法解码");
  } finally {
    if (!decoder.isDestroyed()) decoder.destroy();
  }
}

export async function prepareNewsProductPhoto(
  product: CatalogProduct,
): Promise<Buffer | undefined> {
  if (!product.imageUrl) return undefined;
  const url = new URL(product.imageUrl);
  if (!photoOrigins.has(url.origin) || url.username || url.password)
    throw new Error("GPT 无法读取这个外部图片地址，可切换为使用产品原图");
  const bytes = await downloadPhoto(url);
  if (
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  )
    return decodeWebp(bytes);
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty())
    throw new Error("产品原图格式无法识别，或图片内容已损坏");
  return image
    .resize({ width: Math.min(image.getSize().width, maxReferenceSize) })
    .toJPEG(88);
}
