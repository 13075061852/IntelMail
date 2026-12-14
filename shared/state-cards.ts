import type { StateDelta } from "./state-delta.js";
import {
  mapCardImages,
  mapCardEntity,
  cardDictionary,
  resolveImage,
} from "./mail/card-images.js";

function transform(delta: StateDelta, map: (value: string) => string) {
  const next = { ...delta };
  if (delta.full) next.full = mapCardImages(delta.full, map);
  if (delta.fields) next.fields = mapCardImages(delta.fields, map);
  if (delta.lists) {
    const lists = { ...delta.lists };
    for (const kind of ["customers", "sendRecords", "mailDrafts"] as const) {
      const patch = lists[kind];
      if (patch)
        lists[kind] = {
          ...patch,
          values: patch.values.map(([id, row]) => [
            id,
            mapCardEntity(kind, row, map),
          ]),
        };
    }
    next.lists = lists;
  }
  return next;
}

/** Each IPC response carries its own dictionary so a new renderer needs no cache. */
export function packStateDelta(delta: StateDelta): StateDelta {
  const { images, reference } = cardDictionary();
  const next = transform(delta, reference);
  return images.length ? { ...next, images } : delta;
}
export function expandStateDelta(delta: StateDelta): StateDelta {
  if (!delta.images) return delta;
  const { images, ...payload } = delta;
  return transform(payload, (key) => resolveImage(images, key));
}
