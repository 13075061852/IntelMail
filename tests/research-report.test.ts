import { test } from "node:test";
import assert from "node:assert/strict";
import { researchSections } from "../shared/customers/research-report.js";
test("plain research gains distinct headings and readable lists without rewriting claims", () => {
  const input =
    "未取得可核实网页。\n\n已有线索与来源：\n- 公司名 Acme\n- 职位 Director\n具体职责未知\n\n客户画像与匹配判断：\n- 可能参与决策，尚待核实。\n\n待核实信息：\n官网和采购需求。";
  const sections = researchSections(input);
  assert.deepEqual(
    sections.map((s) => s.title),
    ["", "已有线索与来源", "客户画像与匹配判断", "待核实信息"],
  );
  assert.deepEqual(sections[1].blocks, [
    { type: "list", items: ["公司名 Acme", "职位 Director\n具体职责未知"] },
  ]);
  assert.deepEqual(sections[2].blocks, [
    { type: "list", items: ["可能参与决策，尚待核实。"] },
  ]);
});
test("Markdown headings, paragraphs and long links remain data, not HTML", () => {
  const text =
    "# 已有资料\n\n**公司名** Acme <script>alert(1)</script>\n\n## 待核实\n\nhttps://example.com/path?q=not-verified\n\n1. 业务范围\n2. 联系人职责";
  const sections = researchSections(text);
  assert.equal(sections[0].title, "已有资料");
  assert.deepEqual(sections[0].blocks, [
    { type: "paragraph", text: "**公司名** Acme <script>alert(1)</script>" },
  ]);
  assert.deepEqual(sections[1].blocks[1], {
    type: "list",
    items: ["业务范围", "联系人职责"],
  });
  assert.ok(
    JSON.stringify(sections).includes(
      "https://example.com/path?q=not-verified",
    ),
  );
});
test("historical single-paragraph reports and all nonempty content remain available", () => {
  assert.deepEqual(researchSections("\n\r\n"), []);
  assert.deepEqual(researchSections("事实：A；推测：B；未知：C"), [
    {
      title: "",
      blocks: [{ type: "paragraph", text: "事实：A；推测：B；未知：C" }],
    },
  ]);
  assert.equal(
    researchSections("**开发信切入点：**\n条件性建议")[0].title,
    "开发信切入点",
  );
});
