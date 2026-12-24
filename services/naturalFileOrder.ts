/**
 * File names in the order a person expects: "2 Plan.pdf" before "10 Budget.pdf", upper and lower
 * case together, in the language of the interface. Files with the same name keep their order.
 */
export const sortedByName = <T extends { name: string }>(files: readonly T[], locale?: string): T[] => {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  return files
    .map((file, index) => ({ file, index }))
    .sort((a, b) => collator.compare(a.file.name, b.file.name) || a.index - b.index)
    .map(({ file }) => file);
};

export const isSortedByName = <T extends { name: string }>(files: readonly T[], locale?: string): boolean =>
  sortedByName(files, locale).every((file, index) => file === files[index]);
