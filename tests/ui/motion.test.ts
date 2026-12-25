import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { moveOffset } from '../../lib/motion.ts';
import { playPageTurn } from '../../components/UI/pageTurn.ts';
import { setOutputDetail, takeOutputDetail } from '../../components/UI/outputNote.ts';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/** A page with only what the motion code asks of it: the tokens, the setting and the direction. */
const screen = ({ reduce = false, direction = 'ltr', transform = '' } = {}) => {
  const css = read('assets/design-tokens.css');
  const scope = globalThis as unknown as Record<string, unknown>;
  scope.window = { matchMedia: () => ({ matches: reduce }) };
  scope.document = { documentElement: {} };
  scope.getComputedStyle = () => ({
    direction,
    transform,
    getPropertyValue: (name: string) => new RegExp(`${name}:\\s*([^;]+);`).exec(css)?.[1] ?? '',
  });
  scope.DOMMatrixReadOnly = class {
    m41: number;
    m42: number;
    constructor(value: string) { [this.m41, this.m42] = value.split(',').map(Number); }
  };
};

interface Played { frames: Array<Record<string, string | number>>; duration: number; cancelled: boolean; onfinish?: () => void }
const layer = () => {
  const played: Played[] = [];
  const node = {
    style: {} as Record<string, string>,
    played,
    animate: (frames: Played['frames'], { duration }: { duration: number }) => {
      const animation = { frames, duration, cancelled: false, cancel() { this.cancelled = true; } };
      played.push(animation);
      return animation;
    },
  };
  return node;
};
const turn = (forward: boolean, turns = true) => {
  const page = layer();
  const paper = layer();
  const old = Object.assign(layer(), { firstElementChild: paper });
  let ended = 0;
  const stop = playPageTurn(page as unknown as HTMLElement, old as unknown as HTMLElement, { url: '', forward, turns }, () => { ended += 1; });
  return { page, paper, old, stop, ended: () => ended };
};

test('the next page uncovers itself under the old one, and an earlier page turns back over it', () => {
  screen();
  const next = turn(true);
  assert.match(String(next.paper.played[0].frames[1].transform), /rotateY\(-90deg\)/);
  assert.equal(next.old.style.zIndex, '2', 'the leaving page is on top');
  assert.equal(next.paper.played[0].duration, 320);
  next.paper.played[0].onfinish?.();
  assert.equal(next.ended(), 1);

  const back = turn(false);
  assert.match(String(back.page.played[0].frames[0].transform), /rotateY\(-90deg\)/);
  assert.equal(back.old.style.zIndex, '0', 'the leaving page lies under the one that comes back');
  back.stop();
  assert.ok([...back.page.played, ...back.paper.played].every((animation) => animation.cancelled));
  assert.equal(back.page.style.transformOrigin, '', 'nothing stays on the page that zooms and pans');
});

test('right to left, the page turns about its right edge', () => {
  screen({ direction: 'rtl' });
  const { paper } = turn(true);
  assert.match(String(paper.played[0].frames[1].transform), /rotateY\(90deg\)/);
  assert.equal(paper.style.transformOrigin, 'right center');
});

test('Reduce Motion, or a page of another shape, only fades', () => {
  for (const [setting, turns] of [[{ reduce: true }, true], [{}, false]] as const) {
    screen(setting);
    const { page, paper, old } = turn(true, turns);
    assert.equal(page.played.length + paper.played.length, 0);
    assert.deepEqual(old.played[0].frames, [{ opacity: 1 }, { opacity: 0 }]);
    assert.equal(old.played[0].duration, 120);
  }
});

test('only an item that is on the move is measured away from where it is drawn', () => {
  screen({ transform: '12,-40' });
  assert.deepEqual(moveOffset({ dataset: { moving: 'follow' } } as unknown as HTMLElement), { x: 12, y: -40 });
  assert.deepEqual(moveOffset({ dataset: {} } as unknown as HTMLElement), { x: 0, y: 0 });
});

test('the motion tokens are the same in the CSS and in its JSON copy', () => {
  const css = read('assets/design-tokens.css');
  const { duration, easing } = JSON.parse(read('assets/design-tokens.json')).motion;
  for (const [name, value] of Object.entries(duration)) assert.match(css, new RegExp(`--duration-${name}: ${value};`));
  for (const [name, value] of Object.entries(easing) as Array<[string, string]>) assert.ok(css.includes(`--ease-${name}: ${value};`), name);
});

test('a size line belongs to its file, not to its name', () => {
  // Two files called report.pdf, compressed together: the second can be ready first.
  const first = new Blob(['first']);
  const second = new Blob(['second']);
  setOutputDetail(first, { text: '3.0 MB to 1.0 MB' });
  setOutputDetail(second, { text: '2.0 MB to 1.9 MB' });
  assert.equal(takeOutputDetail(second)?.text, '2.0 MB to 1.9 MB');
  assert.equal(takeOutputDetail(first)?.text, '3.0 MB to 1.0 MB');
  assert.equal(takeOutputDetail(first), null);
  assert.equal(takeOutputDetail(undefined), null);
});
