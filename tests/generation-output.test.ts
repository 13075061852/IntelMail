import { test } from "node:test";
import assert from "node:assert/strict";
import { parseGenerationReply } from "../shared/composer/generation-output.js";

test("a plain JSON answer is read as-is", () => {
  const parsed = parseGenerationReply(
    JSON.stringify({
      research: "已有线索：公司名 Acme。",
      subject: "Lighting for your next fit-out",
      body: "Hi Jane,\n\nBest regards,",
      zhSubject: "为你的下一个项目提供照明",
      zhBody: "你好 Jane，",
    }),
  );
  assert.equal(parsed.research, "已有线索：公司名 Acme。");
  assert.equal(parsed.subject, "Lighting for your next fit-out");
  assert.equal(parsed.zhSubject, "为你的下一个项目提供照明");
});

test("research returned as a section object is flattened instead of failing", () => {
  const parsed = parseGenerationReply(
    `\`\`\`json\n${JSON.stringify({
      research: {
        已有线索与来源: "用户提供：公司名 Acme",
        客户画像与匹配判断: ["职位是角色", "不能据此断定行业"],
      },
      subject: "A quick lighting question",
      body: "Hi Stanley,",
    })}\n\`\`\``,
  );
  assert.ok(parsed.research.includes("**已有线索与来源**"));
  assert.ok(parsed.research.includes("用户提供：公司名 Acme"));
  assert.ok(parsed.research.includes("不能据此断定行业"));
});

test("research returned as an array, wrapper object or prose-wrapped JSON still parses", () => {
  const array = parseGenerationReply(
    JSON.stringify({
      research: ["第一段", "第二段"],
      subject: "Subject",
      body: "Body",
    }),
  );
  assert.equal(array.research, "第一段\n\n第二段");
  const wrapped = parseGenerationReply(
    JSON.stringify({
      result: { research: "研究", subject: "Subject", body: "Body" },
    }),
  );
  assert.equal(wrapped.subject, "Subject");
  const prose = parseGenerationReply(
    `Here is the result:\n${JSON.stringify({
      research: "研究",
      subject: "Subject",
      body: "Body",
    })}\nHope this helps.`,
  );
  assert.equal(prose.subject, "Subject");
});

test("a draft without research or subject fails with a readable Chinese reason", () => {
  assert.throws(
    () =>
      parseGenerationReply(
        JSON.stringify({ research: "", subject: "S", body: "B" }),
      ),
    /AI 没有给出研究内容/,
  );
  assert.throws(
    () => parseGenerationReply(JSON.stringify({ research: "R", body: "B" })),
    /AI 没有给出邮件主题/,
  );
  assert.throws(() => parseGenerationReply("not json at all"), /重试/);
  assert.throws(
    () =>
      parseGenerationReply(
        JSON.stringify({ research: {}, subject: "", body: "" }),
      ),
    /重试/,
  );
});

test("over-long fields are clipped instead of rejected", () => {
  const parsed = parseGenerationReply(
    JSON.stringify({
      research: "研".repeat(9000),
      subject: "S".repeat(400),
      body: "B".repeat(25000),
    }),
  );
  assert.equal(parsed.research.length, 8000);
  assert.equal(parsed.subject.length, 300);
  assert.equal(parsed.body.length, 20000);
});
