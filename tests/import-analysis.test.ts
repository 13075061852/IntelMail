import { test } from "node:test";
import assert from "node:assert/strict";
import {
  inferImportMapping,
  parseImportAnalysis,
  importCustomersFromRows,
} from "../shared/customers/import-analysis.js";
const rows = [
  {
    公司名称: "Example Ltd",
    邮箱: "sales@example.com",
    官网: "www.example.com",
    国家: "UK",
  },
];
test("recognizes standard Chinese headers locally and imports ordinary emails including s", () => {
  const analysis = inferImportMapping(rows);
  assert.equal(analysis.mapping.email, "邮箱");
  const customers = importCustomersFromRows(rows, analysis.mapping);
  assert.equal(customers.length, 1);
  assert.equal(customers[0].email, "sales@example.com");
  assert.equal(customers[0].website, "https://www.example.com");
});
test("recognizes BOM/space and English headers without AI", () => {
  const data = [
    { "\uFEFFCompany Name ": "Test", "Email Address": "info@test.com" },
  ];
  assert.equal(
    importCustomersFromRows(data, inferImportMapping(data).mapping).length,
    1,
  );
});
test("empty, truncated, malformed and wrong-schema AI output have actionable errors", () => {
  for (const text of [
    "",
    " ",
    '{"mapping":',
    "not json",
    "null",
    '{"email":"邮箱"}',
  ])
    assert.throws(
      () => parseImportAnalysis(text, Object.keys(rows[0])),
      /手动/,
    );
});
test("correctly handles JSON markdown fences, whitespace and notes", () => {
  const analysis = inferImportMapping(rows);
  const result = parseImportAnalysis(
    ` \n\x60\x60\x60json\n${JSON.stringify(analysis)}\n\x60\x60\x60\n`,
    Object.keys(rows[0]),
  );
  assert.deepEqual(result.mapping, analysis.mapping);
});
test("rejects invented headers and does not guess ambiguous email fields", () => {
  const analysis = inferImportMapping(rows);
  analysis.mapping.email = "invented";
  assert.throws(
    () => parseImportAnalysis(JSON.stringify(analysis), Object.keys(rows[0])),
    /不存在/,
  );
  assert.equal(
    inferImportMapping([{ 邮箱: "a@b.com", Email: "c@d.com" }]).mapping.email,
    null,
  );
});
test("keeps incomplete records and invalid email text without making it sendable", () => {
  const analysis = inferImportMapping(rows);
  const data = [
    ...rows,
    { 公司名称: "Bad", 邮箱: "not-an-email", 官网: "", 国家: "" },
    { 公司名称: "", 邮箱: "ok@example.com", 官网: "", 国家: "" },
  ];
  const imported = importCustomersFromRows(data, analysis.mapping);
  assert.equal(imported.length, 3);
  assert.equal(imported[1].email, "");
  assert.equal(imported[1].sourceRows?.[0]["邮箱"], "not-an-email");
  assert.equal(imported[2].name, "");
});
