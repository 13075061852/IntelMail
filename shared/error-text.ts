/** Validation internals are useful in logs but not in the UI. */
const validatorNoise =
  /"code":\s*"(invalid_type|invalid_union|invalid_literal|unrecognized_keys|too_big|too_small|invalid_format)"/;

export function displayError(text: string | undefined) {
  if (!text) return "";
  if (validatorNoise.test(text.replace(/\s+/g, " ")))
    return "AI 返回格式不兼容，本次已跳过；重新研究与写信即可重试";
  return text;
}
