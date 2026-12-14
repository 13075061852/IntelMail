import type { AppState } from "./domain.js";
import { expandStateDelta } from "./state-cards.js";
export const entityKeys = [
  "customers",
  "audit",
  "mailDrafts",
  "sendRecords",
  "customerReplies",
  "contactRules",
] as const;
export type EntityKey = (typeof entityKeys)[number];
export type ListPatch = {
  /** Absent for ordinary edits. Positions address an unchanged ordering. */
  order?: string[];
  positions?: number[];
  insert?: "start" | "end";
  values: [string, unknown][];
};
export type StateDelta = {
  version: number;
  full?: AppState;
  images?: string[];
  fields?: Partial<AppState>;
  removed?: (keyof AppState)[];
  lists?: Partial<Record<EntityKey, ListPatch>>;
};
export function entityId(kind: EntityKey, item: unknown) {
  const row = item as Record<string, unknown>;
  if (kind === "customerReplies")
    return `${row.account}:${(row.message as { id: string }).id}`;
  const id = kind === "contactRules" ? row.email : row.id;
  if (typeof id !== "string" || !id)
    throw new Error(`缺少有效记录标识（${kind}）`);
  return id;
}

function sameValue(a: unknown, b: unknown) {
  return (
    a === b ||
    (typeof a === "object" &&
      typeof b === "object" &&
      JSON.stringify(a) === JSON.stringify(b))
  );
}

export function diffList(
  kind: EntityKey,
  before: readonly unknown[],
  after: readonly unknown[],
  equal = sameValue,
): ListPatch | undefined {
  if (before === after) return;
  const values: ListPatch["values"] = [];
  if (before.length === after.length) {
    const positions: number[] = [];
    let index = 0;
    for (; index < after.length; index++) {
      const prev = before[index],
        item = after[index];
      if (prev === item) continue;
      const id = entityId(kind, item);
      if (id !== entityId(kind, prev)) break;
      if (!equal(prev, item)) {
        positions.push(index);
        values.push([id, item]);
      }
    }
    if (index === after.length)
      return values.length ? { positions, values } : undefined;
    values.length = 0;
  }
  const old = new Map(before.map((item) => [entityId(kind, item), item]));
  const order = after.map((item) => entityId(kind, item));
  if (new Set(order).size !== order.length)
    throw new Error(`工作区中存在重复记录（${kind}），已取消写入`);
  for (let i = 0; i < order.length; i++) {
    const id = order[i],
      item = after[i];
    if (!equal(old.get(id), item)) values.push([id, item]);
  }
  return { order, values };
}

/** A committed audit prefix or sent-mail suffix does not need the old IDs on the wire. */
function inserted(
  kind: EntityKey,
  before: readonly unknown[],
  after: readonly unknown[],
): ListPatch | undefined {
  const added = after.length - before.length;
  if (added <= 0 || !before.length) return;
  const start = before[0] === after[added];
  const offset = start ? added : 0;
  if (!before.every((item, i) => item === after[i + offset])) return;
  const rows = start ? after.slice(0, added) : after.slice(before.length);
  return {
    insert: start ? "start" : "end",
    values: rows.map((row) => [entityId(kind, row), row]),
  };
}

export function applyListPatch(
  kind: EntityKey,
  before: readonly unknown[],
  patch: ListPatch,
) {
  if (patch.insert) {
    const added = patch.values.map(([, row]) => row);
    return patch.insert === "start"
      ? [...added, ...before]
      : [...before, ...added];
  }
  if (patch.order) {
    const rows = new Map(before.map((item) => [entityId(kind, item), item]));
    for (const [id, item] of patch.values) rows.set(id, item);
    return patch.order.map((id) => {
      if (!rows.has(id)) throw new Error("工作区列表已失效，请重新载入");
      return rows.get(id);
    });
  }
  const result = before.slice();
  const positions = patch.positions;
  if (!positions || positions.length !== patch.values.length)
    throw new Error("缺少工作区记录位置");
  patch.values.forEach(([id, item], i) => {
    const index = positions[i];
    if (!before[index] || entityId(kind, before[index]) !== id)
      throw new Error("工作区列表顺序已变化，请重新载入");
    result[index] = item;
  });
  return result;
}

export function mergeState(
  previous: AppState | undefined,
  delta: StateDelta,
): AppState {
  delta = expandStateDelta(delta);
  if (delta.full) return delta.full;
  if (!previous) throw new Error("工作区状态已失效，请重新打开");
  if (
    !delta.removed?.length &&
    !Object.keys(delta.fields ?? {}).length &&
    !Object.keys(delta.lists ?? {}).length
  )
    return previous;
  const next = { ...previous, ...delta.fields };
  for (const key of delta.removed ?? []) Reflect.deleteProperty(next, key);
  for (const kind of entityKeys) {
    const patch = delta.lists?.[kind];
    if (patch)
      Reflect.set(
        next,
        kind,
        applyListPatch(kind, previous[kind] ?? [], patch),
      );
  }
  return next;
}

export class StateFeed {
  private version = 0;
  private previous?: AppState;
  read(state: AppState, version: number): StateDelta {
    const old = this.previous;
    if (state === old && this.version === version) return { version };
    this.previous = state;
    const previousVersion = this.version++;
    if (!old || version !== previousVersion || old.demo !== state.demo)
      return { version: this.version, full: state };
    const fields: Record<string, unknown> = {},
      lists: StateDelta["lists"] = {};
    const removed = (Object.keys(old) as (keyof AppState)[]).filter(
      (key) => !Object.hasOwn(state, key),
    );
    for (const key of Object.keys(state) as (keyof AppState)[]) {
      if (
        !Object.hasOwn(old, key) ||
        old[key] === undefined ||
        state[key] === undefined
      ) {
        if (!Object.hasOwn(old, key) || old[key] !== state[key])
          fields[key] = state[key];
      } else if ((entityKeys as readonly string[]).includes(key)) {
        const kind = key as EntityKey;
        const before = old[kind] ?? [],
          after = state[kind] ?? [];
        const patch =
          inserted(kind, before, after) ?? diffList(kind, before, after);
        if (patch) lists[kind] = patch;
      } else if (!sameValue(old[key], state[key])) fields[key] = state[key];
    }
    return {
      version: this.version,
      fields,
      lists,
      ...(removed.length ? { removed } : {}),
    };
  }
}
