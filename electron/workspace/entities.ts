import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  mapCardEntity,
  cardDictionary,
  resolveImage,
} from "../../shared/mail/card-images.js";
import type { AppState } from "../../shared/domain.js";
import {
  entityKeys,
  entityId,
  applyListPatch,
  diffList,
} from "../../shared/state-delta.js";

export class WorkspaceDataError extends Error {}

/** Stream rows so the full raw JSON and its decoded copy never coexist.
 * A missing record must not silently be published as a valid empty list. */
export function readEntities(db: DatabaseSync): AppState {
  try {
    const result = db
      .prepare("SELECT value FROM workspace_meta WHERE id=1")
      .get();
    if (!result || typeof result.value !== "string")
      throw new Error("Missing workspace metadata");
    const meta = JSON.parse(result.value) as AppState & {
      entityOrder?: Record<string, string[]>;
    };
    if (!meta.entityOrder || !meta.settings || !meta.company)
      throw new Error("Invalid workspace metadata");
    const read = db.prepare("SELECT id,value FROM entities WHERE kind=?");
    const images = new Map<string, string>();
    const intern = (image: string) => {
      const existing = images.get(image);
      if (existing !== undefined) return existing;
      images.set(image, image);
      return image;
    };
    for (const kind of entityKeys) {
      const ids = meta.entityOrder[kind] ?? [];
      if (!Array.isArray(ids)) throw new Error("Invalid order: " + kind);
      const entries = new Map<string, unknown>();
      for (const row of read.iterate(kind)) {
        if (typeof row.value !== "string" || typeof row.id !== "string")
          throw new Error("Invalid row: " + kind);
        const item = JSON.parse(row.value);
        if (row.id !== item.key || entityId(kind, item.value) !== row.id)
          throw new Error("Inconsistent ID: " + kind);
        entries.set(row.id, mapCardEntity(kind, item.value, intern));
      }
      const list = ids.map((id) => {
        const value = entries.get(id);
        if (!entries.delete(id))
          throw new Error("Missing or repeated record: " + kind);
        return value;
      });
      if (entries.size) throw new Error("Unordered records: " + kind);
      Reflect.set(meta, kind, list);
    }
    delete meta.entityOrder;
    return meta;
  } catch (error) {
    throw new WorkspaceDataError(
      "工作区记录不完整或顺序异常。请保留原数据目录和备份，修复后再打开。",
      { cause: error },
    );
  }
}

function cloneRecord(kind: string, value: unknown) {
  if (kind !== "customers" && kind !== "sendRecords" && kind !== "mailDrafts")
    return structuredClone(value);
  const { images, reference } = cardDictionary();
  const packed = mapCardEntity(kind, value, reference);
  const copy = structuredClone(packed);
  return images.length
    ? mapCardEntity(kind, copy, (key) => resolveImage(images, key))
    : copy;
}

function metadata(state: AppState) {
  const meta: Partial<AppState> = { ...state };
  for (const kind of entityKeys) delete meta[kind];
  return meta;
}

/** Runs inside the caller's transaction. No in-memory state is published before COMMIT. */
export function writeEntities(
  db: DatabaseSync,
  state: AppState,
  previous?: AppState,
): AppState {
  const meta = metadata(state);
  const oldMeta = previous && metadata(previous);
  const changed = !oldMeta || !isDeepStrictEqual(meta, oldMeta);
  const next = (changed ? structuredClone(meta) : { ...oldMeta }) as AppState;
  const orders = new Map<string, string[]>();
  let upsert: ReturnType<DatabaseSync["prepare"]> | undefined;
  let remove: ReturnType<DatabaseSync["prepare"]> | undefined;
  for (const kind of entityKeys) {
    const before = previous?.[kind] ?? [];
    const after = state[kind] ?? [];
    const patch = diffList(kind, before, after, isDeepStrictEqual);
    if (!patch) {
      if (state[kind] !== undefined) Reflect.set(next, kind, before);
      continue;
    }
    if (patch.order) {
      orders.set(kind, patch.order);
      const retained = new Set(patch.order);
      for (const old of before) {
        const id = entityId(kind, old);
        if (retained.has(id)) continue;
        remove ??= db.prepare("DELETE FROM entities WHERE kind=? AND id=?");
        remove.run(kind, id);
      }
    }
    // Clone just the changed rows so a caller cannot edit a committed snapshot.
    patch.values = patch.values.map(([id, value]) => {
      const copy = cloneRecord(kind, value);
      upsert ??= db.prepare(
        "INSERT INTO entities(kind,id,value) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value",
      );
      upsert.run(kind, id, JSON.stringify({ key: id, value: copy }));
      return [id, copy];
    });
    if (state[kind] !== undefined)
      Reflect.set(next, kind, applyListPatch(kind, before, patch));
  }
  if (previous && !changed && orders.size) {
    // A new audit entry should not allocate a string for every customer UUID.
    const path = [...orders.keys()].map(() => "?, json(?)").join(", ");
    const params = [...orders].flatMap(([key, value]) => [
      "$.entityOrder." + key,
      JSON.stringify(value),
    ]);
    db.prepare(
      "UPDATE workspace_meta SET value=json_set(value," + path + ") WHERE id=1",
    ).run(...params);
  } else if (changed || orders.size) {
    const entityOrder = Object.fromEntries(
      entityKeys.map((kind) => [
        kind,
        (state[kind] ?? []).map((item) => entityId(kind, item)),
      ]),
    );
    db.prepare(
      "INSERT INTO workspace_meta(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
    ).run(JSON.stringify({ ...meta, entityOrder }));
  }
  return next;
}
