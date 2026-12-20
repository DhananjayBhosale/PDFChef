/**
 * Find the items a batch operation refuses, by halves.
 *
 * `holds` runs the operation on a group and says whether it succeeded. The whole set is already
 * known to fail, so the search starts from its halves: one bad item among n costs about
 * 2·log2(n) trials instead of n. A group still untried when the trials run out is reported whole.
 *
 * A group that fails while both its halves hold fails from a combination: two paragraphs that each
 * save alone but not together. Its first half is kept, and the second half's items join it one at
 * a time; only the ones that break the growing group are reported, so one clash no longer blocks
 * every paragraph.
 */
export const findRefusingItems = async <T>(
  items: readonly T[],
  holds: (group: T[]) => Promise<boolean>,
  maxTrials = 48,
): Promise<T[]> => {
  const refusing: T[] = [];
  let trials = 0;
  const visit = async (group: T[], knownToFail: boolean): Promise<void> => {
    if (group.length === 0) return;
    if (!knownToFail) {
      if (trials >= maxTrials) {
        refusing.push(...group);
        return;
      }
      trials += 1;
      if (await holds(group)) return;
    }
    if (group.length === 1) {
      refusing.push(group[0]);
      return;
    }
    const middle = Math.ceil(group.length / 2);
    const before = refusing.length;
    await visit(group.slice(0, middle), false);
    await visit(group.slice(middle), false);
    if (refusing.length !== before) return;
    const accepted = group.slice(0, middle);
    for (const item of group.slice(middle)) {
      if (trials >= maxTrials) {
        refusing.push(item);
        continue;
      }
      trials += 1;
      if (await holds([...accepted, item])) accepted.push(item);
      else refusing.push(item);
    }
  };
  await visit([...items], true);
  return refusing.length > 0 ? refusing : [...items];
};
