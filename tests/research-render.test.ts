import { test } from "node:test";
import assert from "node:assert/strict";
import { displayError } from "../shared/error-text.js";
import { researchSections } from "../shared/customers/research-report.js";

test("validator internals never reach the interface", () => {
  const raw = `[
  {
    "expected": "string",
    "code": "invalid_type",
    "path": ["research"],
    "message": "Invalid input: expected string, received object"
  }
]`;
  assert.equal(
    displayError(raw),
    "AI 返回格式不兼容，本次已跳过；重新研究与写信即可重试",
  );
  assert.equal(
    displayError("AI 3 分钟内没有返回结果"),
    "AI 3 分钟内没有返回结果",
  );
  assert.equal(displayError(undefined), "");
});

test("reports without markdown or colon headings keep every line", () => {
  const text =
    "未取得可核实的公开网页。本次仅基于用户提供的零散客户资料分析。\n\n" +
    "已有线索与来源\n" +
    "1) 用户提供（客户侧）：公司名 Wildebeest；联系人 Jane Lee。\n" +
    "2) 本次实际抓取证据：仅有一次网站尝试。\n\n" +
    "客户画像与匹配判断\n" +
    "1) 可确认的只有角色与联系方式。";
  const sections = researchSections(text);
  assert.deepEqual(
    sections.map((section) => section.title),
    ["", "已有线索与来源", "客户画像与匹配判断"],
  );
  const blocks = JSON.stringify(sections);
  for (const line of [
    "未取得可核实的公开网页",
    "联系人 Jane Lee",
    "仅有一次网站尝试",
    "可确认的只有角色与联系方式",
  ])
    assert.ok(blocks.includes(line), `missing ${line}`);
});

test("a short line that does not introduce a list stays plain text", () => {
  const sections = researchSections("已有线索与来源\n这一段是普通叙述。");
  assert.deepEqual(sections, [
    {
      title: "",
      blocks: [
        { type: "paragraph", text: "已有线索与来源\n这一段是普通叙述。" },
      ],
    },
  ]);
});
