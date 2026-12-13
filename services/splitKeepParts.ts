/**
 * Whether a split hands its parts back as PDFs besides the ZIP: always (`true`), never (`false`),
 * or only when the ZIP is over that many bytes (a number: the platform's file limit), so a ZIP too
 * big to keep can be saved as its parts instead (Split on Android, owner 14 Dec 2026). A ZIP that
 * fits then costs no second copy of every part.
 */
export type KeepSplitParts = boolean | number;

export const keepsSplitParts = (keepParts: KeepSplitParts, archiveBytes: number): boolean =>
  keepParts === true || (typeof keepParts === 'number' && archiveBytes > keepParts);
