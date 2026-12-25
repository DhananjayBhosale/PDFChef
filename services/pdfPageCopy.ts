import { LocalizedError } from './i18n/errors.ts';
import {
  PDFArray, PDFBool, PDFDict, PDFDocument, PDFHexString, PDFName, PDFObjectCopier,
  PDFObject, PDFPage, PDFPageLeaf, PDFRef, PDFStream, PDFString,
} from 'pdf-lib';

const name = PDFName.of;
const textOf = (value: unknown) => value instanceof PDFString || value instanceof PDFHexString
  ? value.decodeText() : '';

const namesUnder = (field: PDFDict, prefix = '', visited = new Set<PDFDict>()): string[] => {
  if (visited.has(field)) return [];
  visited.add(field);
  const partial = textOf(field.lookup(name('T')));
  const full = [prefix, partial].filter(Boolean).join('.');
  const children = field.lookupMaybe(name('Kids'), PDFArray)?.asArray() ?? [];
  return children.length
    ? children.flatMap(reference => namesUnder(field.context.lookup(reference, PDFDict), full, visited))
    : full ? [full] : [];
};

/**
 * True when the XFA layer, not the pages, holds the form: the file asks to be drawn from XFA
 * (/NeedsRendering), or no page has a form field for a reader without XFA to show.
 */
const isDynamicXfa = (source: PDFDocument, form: PDFDict): boolean => {
  if (source.catalog.lookup(name('NeedsRendering')) === PDFBool.True) return true;
  if (!form.lookupMaybe(name('Fields'), PDFArray)?.size()) return true;
  return !source.getPages().some(page => (page.node.Annots()?.asArray() ?? []).some(reference => {
    const annotation = source.context.lookup(reference);
    return annotation instanceof PDFDict && annotation.lookup(name('Subtype')) === name('Widget');
  }));
};

/** A damaged name tree can loop or run very deep. Reading stops at this many nodes. */
const MAX_NAME_TREE_NODES = 20_000;

/**
 * Every named destination of a PDF: the old /Dests dictionary and the /Names /Dests name tree.
 * Never throws: a damaged dictionary or tree gives the destinations that could be read, so the
 * pages are still copied (a link to a destination that could not be read is removed, as a link to a
 * page that was left out is).
 */
export const readNamedDestinations = (source: PDFDocument): Map<string, PDFObject> => {
  const namedDestinations = new Map<string, PDFObject>();
  try {
    const legacyDestinations = source.catalog.lookup(name('Dests'));
    if (legacyDestinations instanceof PDFDict) {
      for (const [key, value] of legacyDestinations.entries()) namedDestinations.set(key.decodeText(), value);
    }
    const names = source.catalog.lookup(name('Names'));
    // The tree is walked with a list, not by recursion: a chain of 100,000 /Kids must not overflow.
    const pending: Array<PDFObject | undefined> = names instanceof PDFDict ? [names.lookup(name('Dests'))] : [];
    const visited = new Set<PDFDict>();
    while (pending.length && visited.size < MAX_NAME_TREE_NODES) {
      const tree = pending.pop();
      if (!(tree instanceof PDFDict) || visited.has(tree)) continue;
      visited.add(tree);
      const entries = tree.lookup(name('Names'));
      for (let index = 0; entries instanceof PDFArray && index + 1 < entries.size(); index += 2) {
        namedDestinations.set(textOf(entries.lookup(index)), entries.get(index + 1));
      }
      const kids = tree.lookup(name('Kids'));
      // Pushed last to first, so the kids are read first to last, as before.
      for (let index = kids instanceof PDFArray ? kids.size() - 1 : -1; index >= 0; index -= 1) {
        pending.push((kids as PDFArray).lookup(index));
      }
    }
  } catch {
    // What was read so far is still right.
  }
  return namedDestinations;
};

/** Read once per source: Split copies from one document once for every part. */
const namedDestinationsOf = new WeakMap<PDFDocument, Map<string, PDFObject>>();
const cachedNamedDestinations = (source: PDFDocument) => {
  let destinations = namedDestinationsOf.get(source);
  if (!destinations) namedDestinationsOf.set(source, destinations = readNamedDestinations(source));
  return destinations;
};

/** The page references of a source and the form widgets on its pages, read once per source. */
const referencesOf = new WeakMap<PDFDocument, { pages: Set<PDFObject>; widgets: Set<PDFObject> }>();
const annotationsOn = (page: PDFPage) => {
  const annotations = page.node.lookup(name('Annots'));
  return annotations instanceof PDFArray ? annotations.asArray() : [];
};
const pageAndWidgetReferences = (source: PDFDocument) => {
  let references = referencesOf.get(source);
  if (!references) {
    const pages = source.getPages();
    references = {
      pages: new Set(pages.map(page => page.ref)),
      widgets: new Set(pages.flatMap(annotationsOn).filter(reference => {
        const annotation = reference instanceof PDFRef ? source.context.lookup(reference) : undefined;
        // One with /Kids is a field too, and may lead to widgets on the selected pages.
        return annotation instanceof PDFDict && annotation.lookup(name('Subtype')) === name('Widget') && !annotation.has(name('Kids'));
      })),
    };
    referencesOf.set(source, references);
  }
  return references;
};

/**
 * Put a stand-in where the copier would otherwise follow a reference out of the selection. A link to
 * a left-out page, or (through /AcroForm) a field's widget on one, made the copier bring that whole
 * page with its pictures and fonts, only for it to be removed again: splitting a linked PDF or a
 * form copied the whole file once per part. A stand-in is removed exactly as the copy was.
 */
const skipLeftOutPages = (copier: PDFObjectCopier, destination: PDFDocument, source: PDFDocument, indices: number[]) => {
  const pages = source.getPages();
  const selected = new Set(indices.map(index => pages[index]));
  if (selected.size === pages.length) return;
  const outside = pageAndWidgetReferences(source);
  const kept = new Set<PDFObject>();
  selected.forEach(page => {
    if (!page) return;
    kept.add(page.ref);
    annotationsOn(page).forEach(reference => kept.add(reference));
  });
  const otherPage = destination.context.register(destination.context.obj({ Type: 'Page' }));
  const otherWidget = destination.context.register(destination.context.obj({ Subtype: 'Widget' }));
  const standIn = (reference: PDFObject) => {
    if (kept.has(reference)) return undefined;
    if (outside.pages.has(reference)) return otherPage;
    return outside.widgets.has(reference) ? otherWidget : undefined;
  };
  // pdf-lib's own map of already copied objects (PDFObjectCopier, pdf-lib 1.17.1).
  const copied = (copier as unknown as { traversedObjects: Map<PDFObject, PDFObject> }).traversedObjects;
  const has = copied.has.bind(copied);
  const get = copied.get.bind(copied);
  copied.has = reference => has(reference) || Boolean(standIn(reference));
  copied.get = reference => get(reference) ?? standIn(reference);
};

/** Copy the page and its field tree with one reference map, including widget page pointers. */
export const copyPagesWithForms = async (
  destination: PDFDocument, source: PDFDocument, indices: number[],
): Promise<PDFPage[]> => {
  let sourceForm = source.catalog.lookupMaybe(name('AcroForm'), PDFDict);
  if (sourceForm?.has(name('XFA'))) {
    // Dynamic XFA draws its pages from the XFA layer, so copied pages would only say "Please wait".
    if (isDynamicXfa(source, sourceForm)) {
      throw new LocalizedError("pdf-page-copy.this.pdf.uses.xfa.forms.export.a.f940e0");
    }
    // Static XFA repeats every field as a normal form field on real page content. The copy keeps
    // those fields and their values and leaves the XFA layer out, so every reader shows the same
    // form (Conductor decision, Dec 2026). The source document is not changed. When a server
    // filled only the XFA data, the normal field value is kept and the XFA one is dropped: pdf.js,
    // Chrome and PDF Chef's preview already show the normal value; only Adobe Reader showed the
    // other (review pdfchef-followups-1, note 1).
    sourceForm = sourceForm.clone();
    sourceForm.delete(name('XFA'));
  }

  await source.flush();
  const copier = PDFObjectCopier.for(source.context, destination.context);
  skipLeftOutPages(copier, destination, source, indices);
  const pages = indices.map(index => {
    const reference = copier.copy(source.getPage(index).ref);
    const node = destination.context.lookup(reference);
    if (!(node instanceof PDFPageLeaf)) throw new LocalizedError("pdf-page-copy.a.selected.pdf.page.could.not.be.02cd4a");
    return PDFPage.of(node, reference, destination);
  });
  const retainedPageRefs = new Set(pages.map(page => page.ref));

  // PDFObjectCopier follows links and annotation page pointers. Use the same page
  // reference map for every donor, then cut references to pages outside this copy.
  // Callers prune the now-detached objects before serializing the result.
  const finish = (fieldRoots: PDFObject[] = []) => {
    const resolveDestination = (value: PDFObject): PDFArray | undefined => {
      let target = destination.context.lookup(value);
      if (target instanceof PDFName || target instanceof PDFString || target instanceof PDFHexString) {
        const sourceTarget = cachedNamedDestinations(source).get(target.decodeText());
        if (!sourceTarget) return;
        target = destination.context.lookup(copier.copy(sourceTarget));
      }
      if (target instanceof PDFDict) target = target.lookup(name('D'));
      if (target instanceof PDFArray && retainedPageRefs.has(target.get(0) as PDFRef)) return target;
    };
    const visited = new Set<PDFObject>();
    const retain = (value: PDFObject): boolean => {
      const object = destination.context.lookup(value);
      if (!object) return true;
      if (object instanceof PDFDict && object.lookup(name('Type')) === name('Page') &&
          (!(value instanceof PDFRef) || !retainedPageRefs.has(value))) return false;
      if (object instanceof PDFDict && object.lookup(name('S')) === name('GoTo')) {
        const target = object.get(name('D'));
        const resolved = target && resolveDestination(target);
        if (!resolved) return false;
        object.set(name('D'), resolved);
      }
      if (visited.has(object)) return true;
      visited.add(object);
      if (object instanceof PDFDict) {
        if (object.lookup(name('Subtype')) === name('Link') && object.has(name('Dest'))) {
          const resolved = resolveDestination(object.get(name('Dest'))!);
          if (resolved) object.set(name('Dest'), resolved);
          else object.delete(name('Dest'));
        }
        for (const [key, child] of object.entries()) {
          if (!retain(child)) object.delete(key);
        }
      } else if (object instanceof PDFArray) {
        for (let index = object.size() - 1; index >= 0; index -= 1) {
          if (!retain(object.get(index))) object.remove(index);
        }
      } else if (object instanceof PDFStream) {
        retain(object.dict);
      }
      return true;
    };
    pages.forEach(page => retain(page.ref));
    fieldRoots.forEach(retain);
    return pages;
  };
  if (!sourceForm) return finish();

  const widgets = new Set<PDFDict>();
  for (const page of pages) {
    for (const reference of page.node.Annots()?.asArray() ?? []) {
      const annotation = destination.context.lookup(reference, PDFDict);
      if (annotation.lookup(name('Subtype')) === name('Widget')) {
        annotation.set(name('P'), page.ref);
        widgets.add(annotation);
      }
    }
  }

  const copiedForm = copier.copy(sourceForm);
  const retained = new Set<PDFDict>();
  const visited = new Set<PDFDict>();
  const allPages = new Set(indices).size === source.getPageCount();
  const keepField = (reference: unknown): boolean => {
    const field = destination.context.lookup(reference as PDFRef, PDFDict);
    if (visited.has(field)) return retained.has(field);
    visited.add(field);
    const kids = field.lookupMaybe(name('Kids'), PDFArray);
    if (kids) {
      for (let index = kids.size() - 1; index >= 0; index -= 1) {
        if (!keepField(kids.get(index))) kids.remove(index);
      }
    }
    const keep = widgets.has(field) || Boolean(kids?.size()) || (
      allPages && !kids && field.lookup(name('Subtype')) !== name('Widget')
    );
    if (keep) retained.add(field);
    return keep;
  };
  const roots = (copiedForm.lookupMaybe(name('Fields'), PDFArray)?.asArray() ?? []).filter(keepField);
  if (!roots.length) return finish();

  let targetForm = destination.catalog.lookupMaybe(name('AcroForm'), PDFDict);
  if (!targetForm) {
    targetForm = destination.context.obj({ Fields: [] });
    destination.catalog.set(name('AcroForm'), destination.context.register(targetForm));
  }
  const targetRoots = targetForm.lookup(name('Fields'), PDFArray);

  // Imported appearance streams keep their own resources. Default appearances also need
  // unique resource names, otherwise editing a field from PDF B can use PDF A's font.
  let targetResources = targetForm.lookupMaybe(name('DR'), PDFDict);
  if (!targetResources) {
    targetResources = destination.context.obj({});
    targetForm.set(name('DR'), targetResources);
  }
  const renamed = new Map<string, Map<string, string>>();
  for (const [category, value] of copiedForm.lookupMaybe(name('DR'), PDFDict)?.entries() ?? []) {
    const resources = destination.context.lookup(value);
    if (!(resources instanceof PDFDict)) {
      if (!targetResources.has(category)) targetResources.set(category, value);
      continue;
    }
    let targetCategory = targetResources.lookupMaybe(category, PDFDict);
    if (!targetCategory) {
      targetCategory = destination.context.obj({});
      targetResources.set(category, targetCategory);
    }
    for (const [key, resource] of resources.entries()) {
      let unique = key;
      for (let suffix = 2; targetCategory.has(unique); suffix += 1) {
        unique = name(`${key.decodeText()}_${suffix}`);
      }
      targetCategory.set(unique, resource);
      if (unique !== key) {
        const aliases = renamed.get(category.decodeText()) ?? new Map<string, string>();
        aliases.set(key.toString(), unique.toString());
        renamed.set(category.decodeText(), aliases);
      }
    }
  }
  const rewriteAppearance = (field: PDFDict) => {
    const appearance = textOf(field.lookup(name('DA')));
    const categories: Record<string, string> = {
      Tf: 'Font', gs: 'ExtGState', CS: 'ColorSpace', cs: 'ColorSpace', SCN: 'Pattern', scn: 'Pattern',
    };
    if (appearance) field.set(name('DA'), PDFString.of(appearance.replace(
      /(\/[^\s()[\]<>/%]+)(\s+(?:[-+\d.]+\s+)?(Tf|gs|CS|cs|SCN|scn)\b)/g,
      (_, token, suffix, operator) => `${renamed.get(categories[operator])?.get(token) ?? token}${suffix}`,
    )));
  };
  const rootNames = new Set(targetRoots.asArray().map(reference =>
    textOf(destination.context.lookup(reference, PDFDict).lookup(name('T')))));
  const fieldNames = new Set(targetRoots.asArray().flatMap(reference =>
    namesUnder(destination.context.lookup(reference, PDFDict))));
  for (const reference of roots) {
    const root = destination.context.lookup(reference, PDFDict);
    const originalName = textOf(root.lookup(name('T')));
    const descendants = namesUnder(root);
    let unique = originalName;
    const namesWith = (prefix: string) => descendants.map(value => originalName
      ? prefix + value.slice(originalName.length) : [prefix, value].filter(Boolean).join('.'));
    for (let suffix = 2;
      (unique && rootNames.has(unique)) || namesWith(unique).some(value => fieldNames.has(value));
      suffix += 1) unique = `${originalName || 'Imported'}_${suffix}`;
    if (unique !== originalName) root.set(name('T'), PDFHexString.fromText(unique));
    rootNames.add(unique);
    namesWith(unique).forEach(value => fieldNames.add(value));
    for (const key of ['DA', 'Q']) {
      if (!root.has(name(key)) && copiedForm.has(name(key))) root.set(name(key), copiedForm.get(name(key))!);
    }
    targetRoots.push(reference);
  }
  retained.forEach(rewriteAppearance);
  if (copiedForm.has(name('NeedAppearances'))) {
    targetForm.set(name('NeedAppearances'), copiedForm.get(name('NeedAppearances'))!);
  }
  const calculations = copiedForm.lookupMaybe(name('CO'), PDFArray)?.asArray().filter(reference =>
    retained.has(destination.context.lookup(reference, PDFDict))) ?? [];
  if (calculations.length) {
    const order = targetForm.lookupMaybe(name('CO'), PDFArray) ?? destination.context.obj([]);
    calculations.forEach(reference => order.push(reference));
    targetForm.set(name('CO'), order);
  }
  return finish(roots);
};
