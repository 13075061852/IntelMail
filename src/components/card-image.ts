/** Uploaded card artwork is normalised so it stays small enough for inline mail. */
export const MAX_CARD_BYTES = 1_500_000;
const maxWidth = 1600;

export async function prepareCardImage(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/i.test(file.type))
    throw new Error("请选择 PNG、JPG 或 WEBP 图片");
  if (file.size > 20_000_000) throw new Error("图片超过 20MB，请先压缩再上传");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("这张图片无法读取，请换一张");
  }
  try {
    const scale = Math.min(1, maxWidth / bitmap.width);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法处理这张图片");
    // Uploaded cards may be transparent; mails read better on white.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    let dataUrl = canvas.toDataURL("image/png");
    if (dataUrl.length > MAX_CARD_BYTES)
      dataUrl = canvas.toDataURL("image/jpeg", 0.92);
    if (dataUrl.length > MAX_CARD_BYTES)
      throw new Error("图片仍然太大，请压缩到 1MB 以内再上传");
    return dataUrl;
  } finally {
    bitmap.close();
  }
}
