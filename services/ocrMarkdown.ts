/**
 * Extracted text as Markdown (review, Jul 2026: "converts Scanned Image PDF into .Md file directly,
 * with good accuracy"). Each page is a "## Page N" section. Lines of one paragraph are joined (a
 * word broken with a hyphen at the end of a line is joined back), bullets become "- " items,
 * numbered and lettered items stay as they are, and characters Markdown would read as formatting are escaped.
 */

const BULLET = /^\s*[•·▪◦●○■□➢➤►\-*–—]\s+/u;
const NUMBERED = /^\s*(\d{1,3})[.)]\s+/;
const LETTERED = /^\s*([a-zA-Z]|[ivxIVX]{1,4})([.)])\s+/;
const ROMAN = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii'];

/** "b" comes after "a", "ii" after "i", in the same case. */
const follows = (label: string, before: string) => {
  const [first, second] = [before.toLowerCase(), label.toLowerCase()];
  if ((first === before) !== (second === label)) return false;
  if (first.length === 1 && second.length === 1 && second.charCodeAt(0) === first.charCodeAt(0) + 1) return true;
  return ROMAN.includes(first) && ROMAN.indexOf(second) === ROMAN.indexOf(first) + 1;
};

/**
 * The lines that start with a letter as a list mark. "a)" always is one. "a." is one only with its
 * neighbour ("b." below or above): alone it is a name or an abbreviation, as in "J. Kumar".
 */
const letteredItems = (lines: string[]) => {
  const items = new Set<number>();
  let last: { line: number; label: string } | null = null;
  lines.forEach((text, line) => {
    const match = LETTERED.exec(text);
    if (!match) return;
    const [, label, mark] = match;
    if (mark === ')') { items.add(line); return; }
    if (last && follows(label, last.label)) items.add(last.line).add(line);
    last = { line, label };
  });
  return items;
};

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
  const blocks: Array<{ text: string; item: boolean }> = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ text: escapeStart(escapeInline(joinLines(paragraph))), item: false });
    paragraph = [];
  };
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((line) => line.replace(/\s+$/, ''));
  const lettered = letteredItems(lines);
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) { flush(); continue; }
    if (BULLET.test(line)) {
      flush();
      blocks.push({ text: `- ${escapeInline(line.replace(BULLET, '').trim())}`, item: true });
      continue;
    }
    const numbered = NUMBERED.exec(line);
    if (numbered) {
      flush();
      blocks.push({ text: `${numbered[1]}. ${escapeInline(line.replace(NUMBERED, '').trim())}`, item: true });
      continue;
    }
    if (lettered.has(index)) {
      flush();
      const [, label, mark] = LETTERED.exec(line)!;
      blocks.push({ text: `${label}${mark === ')' ? '\\)' : '.'} ${escapeInline(line.replace(LETTERED, '').trim())}`, item: true });
      continue;
    }
    paragraph.push(line);
  }
  flush();
  // List items sit together; paragraphs are separated by a blank line.
  return blocks.reduce((out, block, index) => {
    if (index === 0) return block.text;
    return `${out}${block.item && blocks[index - 1].item ? '\n' : '\n\n'}${block.text}`;
  }, '');
};

export const ocrPagesToMarkdown = (pages: ReadonlyArray<{ pageNumber: number; text: string }>): string => {
  const withText = pages.filter((page) => page.text.trim());
  if (withText.length === 1 && pages.length === 1) return `${textToMarkdown(withText[0].text)}\n`;
  return `${withText.map((page) => `## Page ${page.pageNumber}\n\n${textToMarkdown(page.text)}`).join('\n\n')}\n`;
};
