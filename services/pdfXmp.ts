import { PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from 'pdf-lib';
import { escapeXml } from './xmlText.ts';

/**
 * The document's XMP packet: a second copy of the title, author and the rest, which Acrobat, Finder
 * and others show before the information dictionary. Editing Document Info has to change both, or the
 * old author stays in the file. The rest of the packet (the PDF/A mark, dates, ratings) is kept.
 */

export type XmpDetail = 'title' | 'author' | 'subject' | 'keywords' | 'creator' | 'producer';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const DC = 'http://purl.org/dc/elements/1.1/';
const PDF = 'http://ns.adobe.com/pdf/1.3/';
const XMP = 'http://ns.adobe.com/xap/1.0/';

/** Where each detail is kept; the first place is where it is written, the others are old copies. */
const PLACES: Record<XmpDetail, ReadonlyArray<readonly [namespace: string, name: string]>> = {
  title: [[DC, 'title'], [PDF, 'Title'], [XMP, 'Title']],
  author: [[DC, 'creator'], [PDF, 'Author'], [XMP, 'Author']],
  subject: [[DC, 'description'], [PDF, 'Subject'], [XMP, 'Description']],
  keywords: [[PDF, 'Keywords'], [DC, 'subject'], [XMP, 'Keywords']],
  creator: [[XMP, 'CreatorTool'], [PDF, 'Creator']],
  producer: [[PDF, 'Producer']],
};

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const prefixesOf = (xmp: string, namespace: string) => [...new Set(
  [...xmp.matchAll(new RegExp(`xmlns:([\\w.-]+)\\s*=\\s*["']${literal(namespace)}["']`, 'g'))].map((match) => literal(match[1])),
)];

/** Matches a property written as an element or as an attribute. Its content is group 1, 2 or 3. */
const propertyPattern = (prefix: string, name: string) => {
  const tag = `${prefix}:${name}`;
  return new RegExp(`<${tag}(?:\\s[^>]*)?/>|<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}\\s*>|\\s${tag}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'g');
};

/** Lists compare the same however they are separated: two names in XMP are "A; B" in the dictionary. */
const comparable = (value: string) => value.split(/[;,]/).map((part) => part.trim()).filter(Boolean).join(', ');

/** The packet with these details in place of the old ones ('' removes one), or null when it cannot be read. */
export const xmpWithDetails = (xmp: string, details: Partial<Record<XmpDetail, string>>): string | null => {
  const [rdf] = prefixesOf(xmp, RDF);
  // Properties in a default namespace have no prefix to find them by.
  const unprefixed = [DC, PDF, XMP].some((namespace) => new RegExp(`xmlns\\s*=\\s*["']${literal(namespace)}`).test(xmp));
  if (!rdf || unprefixed || !xmp.includes(`</${rdf}:RDF`)) return null;
  const itemPattern = new RegExp(`<${rdf}:li(?:\\s[^>]*)?>([\\s\\S]*?)</${rdf}:li\\s*>`, 'g');

  let result = xmp;
  let written = '';
  for (const [detail, places] of Object.entries(PLACES) as Array<[XmpDetail, (typeof PLACES)[XmpDetail]]>) {
    const value = details[detail];
    if (value === undefined) continue;
    const escaped = escapeXml(value);
    const patterns = places.flatMap(([namespace, name]) => prefixesOf(xmp, namespace).map((prefix) => propertyPattern(prefix, name)));
    const old = patterns.flatMap((pattern) => [...result.matchAll(pattern)].map((match) => {
      const content = match[1] ?? match[2] ?? match[3] ?? '';
      const items = [...content.matchAll(itemPattern)].map((item) => item[1]);
      // The items of a title or subject are its translations, the default one first.
      return items.length ? (detail === 'title' || detail === 'subject' ? items[0] : items.join(', ')) : content;
    }));
    // What already says the same is left as its writer stored it.
    if (value && old.length && old.every((text) => comparable(text) === comparable(escaped))) continue;
    for (const pattern of patterns) result = result.replace(pattern, '');
    if (!value) continue;
    const [namespace, name] = places[0];
    const tag = `${namespace === DC ? 'dc' : namespace === PDF ? 'pdf' : 'xmp'}:${name}`;
    const content = namespace !== DC ? escaped
      : detail === 'author' ? `<${rdf}:Seq><${rdf}:li>${escaped}</${rdf}:li></${rdf}:Seq>`
        : `<${rdf}:Alt><${rdf}:li xml:lang="x-default">${escaped}</${rdf}:li></${rdf}:Alt>`;
    written += `<${tag}>${content}</${tag}>`;
  }
  if (!written) return result;
  // Every description in a packet names the same document.
  const about = new RegExp(`\\s${rdf}:about\\s*=\\s*("[^"]*"|'[^']*')`).exec(result)?.[1] ?? '""';
  const end = result.lastIndexOf(`</${rdf}:RDF`);
  return `${result.slice(0, end)}<${rdf}:Description ${rdf}:about=${about} xmlns:dc="${DC}" xmlns:pdf="${PDF}" xmlns:xmp="${XMP}">${written}</${rdf}:Description>${result.slice(end)}`;
};

/** Makes the document's packet, when it has one, agree with its new details. One that cannot be read goes. */
export const updateXmpDetails = (pdfDoc: PDFDocument, details: Partial<Record<XmpDetail, string>>) => {
  const key = PDFName.of('Metadata');
  const entry = pdfDoc.catalog.get(key);
  if (!entry) return;
  const stream = pdfDoc.context.lookup(entry);
  let updated: string | null = null;
  try {
    if (stream instanceof PDFRawStream) {
      updated = xmpWithDetails(new TextDecoder('utf-8', { fatal: true }).decode(decodePDFRawStream(stream).decode()), details);
    }
  } catch {
    // Not UTF-8, or a filter pdf-lib cannot undo.
  }
  if (updated === null || !(entry instanceof PDFRef)) {
    pdfDoc.catalog.delete(key);
    return;
  }
  // Uncompressed, as PDF/A asks, so that any program can find it.
  pdfDoc.context.assign(entry, pdfDoc.context.stream(new TextEncoder().encode(updated), { Type: 'Metadata', Subtype: 'XML' }));
};
