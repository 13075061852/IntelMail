import type { AppState } from "./domain.js";
export const entityKeys = [
  "customers",
  "audit",
  "mailDrafts",
  "sendRecords",
  "customerReplies",
  "contactRules",
] as const;
type EntityKey = (typeof entityKeys)[number];
export type StateDelta = {
  version: number;
  full?: AppState;
  fields?: Partial<AppState>;
  lists?: Partial<
    Record<EntityKey, { order: string[]; values: [string, unknown][] }>
  >;
};
export function entityId(kind: EntityKey, item: unknown) {
  const row = item as Record<string, unknown>;
  return String(
    row.id ??
      (kind === "contactRules"
        ? row.email
        : `${row.account}:${(row.message as { id: string }).id}`),
  );
}
export function mergeState(
  previous: AppState | undefined,
  delta: StateDelta,
): AppState {
  if (delta.full) return delta.full;
  if (!previous) throw new Error("工作区状态已失效，请重新打开");
  const next = { ...previous, ...delta.fields };
  for (const kind of entityKeys) {
    const patch = delta.lists?.[kind];
    if (!patch) continue;
    const rows = new Map(
      (previous[kind] ?? []).map(
        (item) => [entityId(kind, item), item] as [string, unknown],
      ),
    );
    for (const [id, item] of patch.values) rows.set(id, item);
    (next as unknown as Record<string, unknown>)[kind] = patch.order.map((id) =>
      rows.get(id),
    );
  }
  return next;
}
export class StateFeed {
  private version = 0;
  private previous?: AppState;
  read(state: AppState, version: number): StateDelta {
    const old = this.previous;
    this.previous = state;
    const previousVersion = this.version++;
    if (!old || version !== previousVersion)
      return { version: this.version, full: state };
    const fields: Record<string, unknown> = {},
      lists: StateDelta["lists"] = {};
    for (const key of Object.keys(state) as (keyof AppState)[]) {
      if ((entityKeys as readonly string[]).includes(key)) continue;
      if (JSON.stringify(old[key]) !== JSON.stringify(state[key]))
        fields[key] = state[key];
    }
    for (const key of entityKeys) {
      const before = new Map(
        (old[key] ?? []).map((item) => [
          entityId(key, item),
          JSON.stringify(item),
        ]),
      );
      const after = state[key] ?? [];
      const order = after.map((item) => entityId(key, item));
      const values: [string, unknown][] = after
        .filter(
          (item) => before.get(entityId(key, item)) !== JSON.stringify(item),
        )
        .map((item) => [entityId(key, item), item]);
      if (
        values.length ||
        JSON.stringify([...before.keys()]) !== JSON.stringify(order)
      )
        lists[key] = { order, values };
    }
    return { version: this.version, fields, lists };
  }
}
