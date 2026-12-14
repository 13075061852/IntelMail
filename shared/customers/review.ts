import type { Customer, Status } from "../models.js";

/** The identity, workflow and draft a user is about to replace or remove.
 * Never serialize attachment data or the raw spreadsheet for a bulk action. */
export function customerRevision(row: Customer) {
  const draft = row.drafts.at(-1);
  return JSON.stringify([
    row.id,
    row.name,
    row.email,
    row.website,
    row.contact,
    row.country,
    row.industry,
    row.status,
    row.blocked,
    row.sourceRows?.length,
    row.workflow,
    draft?.version,
    draft?.createdAt,
  ]);
}
export const submitting = (status: Status) =>
  status === "queued" || status === "sending";
export const canDeleteCustomer = (status: Status) =>
  !submitting(status) && status !== "uncertain";

export function deletionRequest(
  type: "customer-delete" | "draft-delete",
  rows: readonly Customer[],
) {
  return {
    type,
    ids: rows.map((row) => row.id),
    expected: rows.map(customerRevision),
  };
}

export function validateDeletion(
  rows: readonly Customer[],
  ids: readonly string[],
  expected: readonly string[],
) {
  const indices = new Map(ids.map((id, index) => [id, index]));
  if (
    !ids.length ||
    indices.size !== ids.length ||
    expected.length !== ids.length
  )
    throw new Error("删除清单不完整或包含重复客户，请重新核对");
  let found = 0;
  for (const row of rows) {
    const index = indices.get(row.id);
    if (index === undefined) continue;
    if (submitting(row.status))
      throw new Error("有客户正在排队或发送中，请先取消发送后再删除");
    if (row.status === "uncertain")
      throw new Error("有待核查的发送记录，请先核查结果再删除客户");
    if (customerRevision(row) !== expected[index])
      throw new Error("选择的客户或邮件已变化，请取消后重新核对");
    found++;
  }
  if (found !== ids.length)
    throw new Error("这些客户已不存在或清单不完整，请刷新后重试");
  return indices;
}
