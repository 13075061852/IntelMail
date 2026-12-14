import { templateImageSchema } from "../../shared/composer/template-image.js";
import { z } from "zod";
import type { Composer } from "../agent.js";
import { contentLanguage } from "../../shared/content-languages.js";
import {
  generateRequestSchema,
  translationRequestSchema,
  importRowsSchema,
} from "../../shared/validation.js";
import type { Register } from "./router.js";

type Dependencies = {
  handle: Register;
  composer: Composer;
};

export function registerGeneration({ handle, composer }: Dependencies) {
  handle("generate", (data) => {
    const request = generateRequestSchema.parse(data);
    return composer.generate(
      request.ids,
      request.templateIds,
      request.targetLanguage,
      request.extraFields,
    );
  });
  handle("template:recognize-image", (data) =>
    composer.inputs.recognizeTemplateImage(templateImageSchema.parse(data)),
  );
  handle("generation:progress", () => composer.generationProgress());
  handle("draft:translate", (data) => {
    const request = translationRequestSchema.parse(data);
    return composer.translations.translateDraft(
      request.customerId,
      request.version,
    );
  });
  handle("reply:translate", (data) => {
    const request = z
      .object({
        subject: z.string().max(2000),
        body: z.string().max(50000),
        targetLanguage: contentLanguage.optional(),
        htmlBody: z.string().max(400_000).optional(),
      })
      .refine(
        (r) => r.body.length > 0 || (r.htmlBody?.length ?? 0) > 0,
        "邮件正文为空",
      )
      .parse(data);
    return composer.translations.translateReply(
      request.subject,
      request.body,
      request.targetLanguage,
      request.htmlBody,
    );
  });
  handle("import:analyze", (data) =>
    composer.inputs.analyzeImport(importRowsSchema.parse(data)),
  );
}
