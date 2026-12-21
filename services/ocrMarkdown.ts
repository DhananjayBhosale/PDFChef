/**
 * Extracted text as Markdown (review, Jul 2026: "converts Scanned Image PDF into .Md file directly,
 * with good accuracy"). Each page is a "## Page N" section. Lines of one paragraph are joined (a
 * word broken with a hyphen at the end of a line is joined back), bullets become "- " items,
 * numbered items stay numbered, and characters Markdown would read as formatting are escaped.
 */

const BULLET = /^\s*[•·▪◦●○■□➢➤►\-*–—]\s+/u;
const NUMBERED = /^\s*(\d{1,3}|[a-zA-Z]|[ivxIVX]{1,4})[.)]\s+/;

/** A line that would start a Markdown heading, quote, list or rule is escaped. */
const escapeStart = (line: string) => line
  .replace(/^(\s*)([#>+=|`])/, '$1\\$2')
  .replace(/^(\s*)(\d+)([.)])(\s)/, '$1$2\\$3$4');

const escapeInline = (text: string) => text.replace(/([\\*_`[\]<>])/g, '\\$1');

const joinLines = (lines: string[]) => lines.reduce((paragraph, line) => {
  const trimmed = line.trim();
  if (!paragraph) return trimmed;
  // "infor-\nmation" is one word; "Pune -\nMumbai" keeps its spaced dash.
  if (/[\p{L}]-$/u.test(paragraph) && /^[\p{Ll}]/u.test(trimmed)) return paragraph.slice(0, -1) + trimmed;
  return `${paragraph} ${trimmed}`;
}, '');

export const textToMarkdown = (text: string): string => {
  const blocks: string[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push(escapeStart(escapeInline(joinLines(paragraph))));
    paragraph = [];
  };
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) { flush(); continue; }
    if (BULLET.test(line)) {
      flush();
      blocks.push(`- ${escapeInline(line.replace(BULLET, '').trim())}`);
      continue;
    }
    if (NUMBERED.test(line)) {
      flush();
      const [, label] = NUMBERED.exec(line)!;
      const body = escapeInline(line.replace(NUMBERED, '').trim());
      blocks.push(/^\d+$/.test(label) ? `${label}. ${body}` : `${label}\\) ${body}`);
      continue;
    }
    paragraph.push(line);
  }
  flush();
  // List items sit together; paragraphs are separated by a blank line.
  return blocks.reduce((out, block, index) => {
    if (index === 0) return block;
    const list = (value: string) => /^(- |\d+\. |[a-zA-Z]{1,4}\\\) )/.test(value);
    return `${out}${list(block) && list(blocks[index - 1]) ? '\n' : '\n\n'}${block}`;
  }, '');
};

export const ocrPagesToMarkdown = (pages: ReadonlyArray<{ pageNumber: number; text: string }>): string => {
  const withText = pages.filter((page) => page.text.trim());
  if (withText.length === 1 && pages.length === 1) return `${textToMarkdown(withText[0].text)}\n`;
  return `${withText.map((page) => `## Page ${page.pageNumber}\n\n${textToMarkdown(page.text)}`).join('\n\n')}\n`;
};
