import { parseBlocks } from '@/features/stores/sectionCatalog';

/**
 * SaaS S6b. A store's "Text" section, drawn safely.
 *
 * The seller writes plain text with a small, fixed set of marks:
 *
 *   **bold**   *italic* (or _italic_)
 *   lines starting "- " or "* "   a bulleted list
 *   lines starting "1. "          a numbered list
 *   a blank line                  a new paragraph
 *
 * It is parsed here into React elements; every piece of the seller's text is a
 * text node, so markup in it is shown as written and never interpreted (no
 * `dangerouslySetInnerHTML`, no HTML parser, no links). The app parses the
 * same marks the same way.
 */

const INLINE = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|_[^_\n]+_)/g;

/** Bold and italic inside one line, as React nodes. */
function inlineNodes(line, keyPrefix = 'i') {
  return line.split(INLINE).map((part, index) => {
    const key = `${keyPrefix}-${index}`;
    if (/^\*\*[^*\n]+\*\*$/.test(part)) return <strong key={key}>{part.slice(2, -2)}</strong>;
    if (/^\*[^*\n]+\*$/.test(part) || /^_[^_\n]+_$/.test(part)) return <em key={key}>{part.slice(1, -1)}</em>;
    return part;
  });
}

export function RichText({ text, className }) {
  return (
    <div className={className}>
      {parseBlocks(text).map((block, index) => {
        if (block.kind === 'bullets') {
          return (
            <ul key={index} className="list-disc space-y-1 pl-5">
              {block.items.map((item, position) => (
                <li key={position}>{inlineNodes(item, `${index}-${position}`)}</li>
              ))}
            </ul>
          );
        }
        if (block.kind === 'numbers') {
          return (
            <ol key={index} className="list-decimal space-y-1 pl-5">
              {block.items.map((item, position) => (
                <li key={position}>{inlineNodes(item, `${index}-${position}`)}</li>
              ))}
            </ol>
          );
        }
        return (
          <p key={index}>
            {block.lines.map((line, position) => (
              <span key={position}>
                {position > 0 && <br />}
                {inlineNodes(line, `${index}-${position}`)}
              </span>
            ))}
          </p>
        );
      })}
    </div>
  );
}

export default RichText;
