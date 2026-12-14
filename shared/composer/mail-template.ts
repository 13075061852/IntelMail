/** Remove leaked email conditional-comment delimiters without decoding body HTML.
 * Outlook-only hidden blocks are omitted; revealed HTML keeps its contents.
 */
export function cleanMailTemplateMarkers(value: string): string {
  const lt = "(?:<|&lt;|&#0*60;|&#x0*3c;)";
  const gt = "(?:>|&gt;|&#0*62;|&#x0*3e;)";
  return (
    value
      // Real hidden Outlook blocks contain alternate markup, not browser content.
      .replace(
        /<!--\s*\[if\s+[^\]\r\n]+\]>(?!\s*<!-->)[\s\S]*?<!\s*\[endif\]\s*-->/gi,
        "",
      )
      .replace(
        new RegExp(
          `${lt}!--\\s*\\[if\\s+[^\\]\\r\\n]+\\]\\s*${gt}(?:\\s*${lt}!--${gt})?`,
          "gi",
        ),
        "",
      )
      .replace(
        new RegExp(
          `(?:${lt}!--\\s*)?${lt}!\\s*\\[endif\\]\\s*(?:--)?${gt}`,
          "gi",
        ),
        "",
      )
      .replace(new RegExp(`${lt}!--\\s*\\[endif\\]\\s*--${gt}`, "gi"), "")
  );
}
