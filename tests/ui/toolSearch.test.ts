import assert from 'node:assert/strict';
import test from 'node:test';
import { tools } from '../../components/Tools/toolCatalog.ts';
import { matchesToolSearchQuery, toolSearchScore } from '../../services/toolSearch.ts';

const ranked = (query: string) =>
  tools
    .filter((tool) => matchesToolSearchQuery(tool, query))
    .sort((left, right) => toolSearchScore(right, query) - toolSearchScore(left, query) || tools.indexOf(left) - tools.indexOf(right))
    .map((tool) => tool.path);

test('a query made only of stop words lists every tool, like an empty query', () => {
  const all = ranked('');
  assert.equal(all.length, tools.length);
  for (const query of ['pdf', 'PDF ', 'pdf pdf', ' Pdf  PDF ', 'the pdf']) {
    assert.deepEqual(ranked(query), all, `"${query}" should list every tool`);
  }
});

test('a stop word next to a real word still ranks by the real word', () => {
  const merge = ranked('merge pdf');
  assert.ok(merge.length > 0 && merge.length < tools.length);
  assert.equal(merge[0], ranked('merge')[0]);
  assert.match(merge[0], /merge/);
});
