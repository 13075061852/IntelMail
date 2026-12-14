import { websiteNewsImageUrl } from "./news.js";

const imageKey = (url: string) => websiteNewsImageUrl(url) ?? url;
const imageList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];

function uniqueImages(values: string[]) {
  const images = new Map<string, string>();
  for (const value of values) {
    const url = value.trim();
    const key = imageKey(url);
    if (url && !images.has(key)) images.set(key, url);
  }
  return images;
}

export function readWebsiteProductGallery(raw: string) {
  let fields: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      fields = parsed as Record<string, unknown>;
  } catch {
    /* New and legacy products can have an empty gallery. */
  }
  const studio = typeof fields.studio === "string" ? fields.studio : "";
  const lifestyle =
    typeof fields.lifestyle === "string" ? fields.lifestyle : "";
  const legacyScenes = [
    ...imageList(fields.sceneImages),
    ...imageList(fields.scenes),
  ];
  const images = uniqueImages([
    studio,
    ...imageList(fields.images),
    lifestyle,
    ...legacyScenes,
  ]);
  const scenes = [...uniqueImages([...legacyScenes, lifestyle]).keys()].map(
    (key) => images.get(key)!,
  );
  return { fields, images: [...images.values()], scenes };
}

export function serializeWebsiteProductGallery(
  fields: Record<string, unknown>,
  images: string[],
  scenes: string[],
) {
  const unique = uniqueImages(images);
  const ordered = [...unique.values()];
  const selected = [...uniqueImages(scenes).keys()].flatMap((key) => {
    const image = unique.get(key);
    return image ? [image] : [];
  });
  return JSON.stringify({
    ...fields,
    images: ordered,
    studio: ordered[0] ?? "",
    sceneImages: selected,
    scenes: selected,
    lifestyle: selected[0] ?? "",
  });
}
