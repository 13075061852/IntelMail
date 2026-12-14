import {
  researchSections,
  type ResearchBlock,
} from "../../../shared/customers/research-report";
function inline(text: string) {
  return text
    .split(/(\*\*[^*]+\*\*)/g)
    .map((part, index) =>
      part.startsWith("**") && part.endsWith("**") ? (
        <strong key={index}>{part.slice(2, -2)}</strong>
      ) : (
        part
      ),
    );
}
function Blocks({ blocks }: { blocks: ResearchBlock[] }) {
  return (
    <>
      {blocks.map((block, index) =>
        block.type === "paragraph" ? (
          <p key={index}>{inline(block.text)}</p>
        ) : (
          <ul key={index}>
            {block.items.map((item, i) => (
              <li key={i}>{inline(item)}</li>
            ))}
          </ul>
        ),
      )}
    </>
  );
}
export function ResearchReport({ text }: { text: string }) {
  const sections = researchSections(text);
  return (
    <div className="research-report">
      {sections.map((section, index) => (
        <section className="research-section" key={index}>
          {section.title && <h3>{section.title}</h3>}
          {/* Reports without headings still have to show their text. */}
          <Blocks blocks={section.blocks} />
        </section>
      ))}
    </div>
  );
}
