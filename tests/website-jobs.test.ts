import { test } from "node:test";
import assert from "node:assert/strict";
import {
  incompleteJob,
  interruptNewsJobs,
  retryLanguages,
} from "../shared/website/news-jobs.js";
import {
  websiteNewsTargetLanguages,
  websiteNewsTranslateBatch,
  withWebsiteNewsText,
  websiteNewsText,
  type WebsiteNewsDraft,
} from "../shared/website/news.js";

test("partial and interrupted news translations retain completed text and only retry missing locales for the same master", () => {
  const original: WebsiteNewsDraft = {
    status: "draft",
    slug: "a",
    publishedAt: "2026-12-14",
    titleEn: "A",
    excerptEn: "",
    markdownEn: "Body",
    titleZh: "",
    excerptZh: "",
    markdownZh: "",
    coverUrl: "",
  };
  const done = websiteNewsTargetLanguages.filter((value) => value !== "fr");
  const draft = done.reduce(
    (article, code) =>
      withWebsiteNewsText(article, code, {
        title: code,
        excerpt: "",
        markdown: "Done",
      }),
    original,
  );
  const partial = incompleteJob(draft, new Set(done));
  assert.deepEqual(retryLanguages(draft, partial), ["fr"]);
  assert.equal(
    retryLanguages({ ...draft, titleEn: "changed" }, partial),
    undefined,
  );
  const interrupted = interruptNewsJobs({
    a: { draft, pending: true, message: "translating", completed: done },
  });
  assert.equal(interrupted.a.pending, false);
  assert.deepEqual(retryLanguages(draft, interrupted.a), ["fr"]);
  for (const language of done)
    assert.equal(
      websiteNewsText(interrupted.a.draft, language).markdown,
      "Done",
    );
  const input = {
    requestId: crypto.randomUUID(),
    source: websiteNewsText(draft, "en"),
  };
  assert.ok(
    websiteNewsTranslateBatch.safeParse({ ...input, languages: ["fr"] })
      .success,
  );
  for (const languages of [[], ["en"], ["fr", "fr"], ["zh"], ["unknown"]])
    assert.equal(
      websiteNewsTranslateBatch.safeParse({ ...input, languages }).success,
      false,
    );
});
