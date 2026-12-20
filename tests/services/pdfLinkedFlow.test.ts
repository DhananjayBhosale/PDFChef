import test from 'node:test';
import assert from 'node:assert/strict';
import { flowOverlaps, linkedFlow } from '../../services/pdfLinkedFlow.ts';
import { serializeEditorState } from '../../services/pdfEditorSnapshot.ts';

const target = { left: 60, top: 150, pageIndex: 1 };
const edit = { text: 'A new sentence in two styles', pageIndex: 0, blockId: 'a', reflowing: true };
const piece = (lineIndex: number, x: number, text: string) => ({ lineIndex, text, x, y: 10 + lineIndex * 14, width: 40, fontSize: 10 });
const pieces = [piece(0, 0, 'A new'), piece(1, 0, 'sen'), piece(1, 40, 'tence'), piece(2, 0, 'in two styles')];

test('link moves only whole overflow rows, including style fragments, retaining their spacing', () => {
  const box = linkedFlow(pieces, 1, target, edit.text)!;
  assert.deepEqual(box, { ...target, firstLine: 1, width: 80, height: 28, offsetY: -14 });
  assert.deepEqual(pieces.filter(p => p.lineIndex >= box.firstLine).map(p => p.y + box.offsetY), [10, 10, 24]);
  assert.equal(flowOverlaps(box, { ...target, width: 5, height: 5 }), true);
  assert.equal(flowOverlaps(box, { ...target, top: 190, width: 70, height: 10 }), false);
});

test('a missing, repeated, changed or split word cannot pass as a link', () => {
  for (const text of ['A new sentence in styles', 'A new sentence in two two styles', 'A new example in two styles', 'A new sen tence in two styles']) {
    assert.equal(linkedFlow(pieces, 1, target, text), null);
  }
  assert.equal(linkedFlow(pieces, 3, target, edit.text), null);
  assert.equal(linkedFlow(pieces, 0, target, edit.text), null);
});

test('moving or unlinking a destination marks an already saved edit as dirty', () => {
  const snapshot = (destination?: typeof target) => serializeEditorState([], {}, { a: { ...edit, destination } });
  assert.notEqual(snapshot(target), snapshot());
  assert.notEqual(snapshot(target), snapshot({ ...target, pageIndex: 0 }));
});

test('link validation accepts the same minus and soft hyphen substitutions as export', () => {
  const rows = [piece(0, 0, 'First'), piece(1, 0, 'subtotal -20')];
  assert.ok(linkedFlow(rows, 1, target, 'First\nsub\u00adtotal −20'));
  assert.equal(linkedFlow(rows, 1, target, 'First\nsubtotal +20'), null);
});

test('a continuation clears distant additions but respects rotations and strokes', async () => {
  const { additionOverlaps } = await import('../../services/pdfLinkedFlow.ts');
  const box = linkedFlow(pieces, 1, target, edit.text)!;
  const item = { type: 'rectangle' as const, id: 'a', content: '', pageIndex: 1, x: 0.1, y: 0.2, width: 0.3, height: 0.04 };
  assert.equal(additionOverlaps(box, item, 500, 500), false);
  assert.equal(additionOverlaps(box, { ...item, rotation: 90 }, 500, 500), true);
  assert.equal(additionOverlaps(box, { ...item, y: 0.26 }, 500, 500), true);
});
